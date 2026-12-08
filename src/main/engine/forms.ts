// AcroForm inspection and value updates. Inspection avoids PDFDocument.getForm()
// when no AcroForm exists or XFA is present because pdf-lib otherwise creates an
// empty form dictionary and deletes XFA data as a side effect.
import {
  PDFArray,
  PDFButton,
  PDFCheckBox,
  PDFDict,
  PDFDropdown,
  PDFName,
  PDFOptionList,
  PDFRadioGroup,
  PDFRef,
  PDFSignature,
  StandardFonts,
  PDFTextField,
  type PDFDocument,
  type PDFField,
  type PDFWidgetAnnotation,
} from 'pdf-lib';
import type {
  FormDocumentInfo,
  FormFieldInfo,
  FormFieldKind,
  FormValue,
  FormValuePatch,
  FormWidgetInfo,
} from '../../shared/models';
import { EngineError } from './errors';

export function hasAcroForm(doc: PDFDocument): boolean {
  return doc.catalog.AcroForm() !== undefined;
}

export function hasXfa(doc: PDFDocument): boolean {
  return doc.catalog.AcroForm()?.has(PDFName.of('XFA')) ?? false;
}

export function hasAcroFormFields(doc: PDFDocument): boolean {
  if (!hasAcroForm(doc)) return false;
  if (hasXfa(doc)) return true;
  return (doc.catalog.getAcroForm()?.getAllFields().length ?? 0) > 0;
}

function pageIndexForWidget(doc: PDFDocument, widget: PDFWidgetAnnotation): number | null {
  const pages = doc.getPages();
  const pageRef = widget.P();
  if (pageRef) {
    const direct = pages.findIndex((page) => page.ref === pageRef || page.ref.toString() === pageRef.toString());
    if (direct >= 0) return direct;
  }
  const widgetRef = doc.context.getObjectRef(widget.dict);
  if (!widgetRef) return null;
  const page = doc.findPageForAnnotationRef(widgetRef);
  if (!page) return null;
  const fallback = pages.findIndex((candidate) => candidate.ref === page.ref || candidate.ref.toString() === page.ref.toString());
  return fallback >= 0 ? fallback : null;
}

function widgetsFor(
  doc: PDFDocument,
  field: PDFField,
  radioOptions: string[] = [],
): FormWidgetInfo[] {
  const widgets = field.acroField.getWidgets();
  const out: FormWidgetInfo[] = [];
  for (let index = 0; index < widgets.length; index++) {
    const widget = widgets[index]!;
    const pageIndex = pageIndexForWidget(doc, widget);
    if (pageIndex === null) continue;
    const rect = widget.getRectangle();
    out.push({
      id: `${field.ref.toString()}:${index}`,
      pageIndex,
      rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
      rotationDegrees: widget.getAppearanceCharacteristics()?.getRotation() ?? 0,
      option: radioOptions[index],
    });
  }
  return out;
}

function baseField(field: PDFField, kind: FormFieldKind, value: FormValue): FormFieldInfo {
  return {
    name: field.getName(),
    kind,
    value,
    options: [],
    widgets: [],
    readOnly: field.isReadOnly(),
    required: field.isRequired(),
    supported: true,
  };
}

function unsupported(field: PDFField, kind: FormFieldKind, reason: string): FormFieldInfo {
  const info = baseField(field, kind, '');
  info.supported = false;
  info.unsupportedReason = reason;
  return info;
}

function inspectField(doc: PDFDocument, field: PDFField): FormFieldInfo {
  let info: FormFieldInfo;
  if (field instanceof PDFTextField) {
    if (field.isPassword()) {
      info = unsupported(field, 'text', 'Password form fields are not exposed or edited in this version.');
    } else if (field.isFileSelector()) {
      info = unsupported(field, 'text', 'File-selector form fields are not supported.');
    } else if (field.isRichFormatted()) {
      info = unsupported(field, 'text', 'Rich-text and XFA-style field content is not supported.');
    } else {
      info = baseField(field, 'text', field.getText() ?? '');
      info.multiline = field.isMultiline();
      info.maxLength = field.getMaxLength();
    }
  } else if (field instanceof PDFCheckBox) {
    info = baseField(field, 'checkbox', field.isChecked());
  } else if (field instanceof PDFRadioGroup) {
    const options = field.getOptions();
    info = baseField(field, 'radio', field.getSelected() ?? '');
    info.options = options;
  } else if (field instanceof PDFDropdown) {
    info = baseField(field, 'dropdown', field.getSelected());
    info.options = field.getOptions();
    info.multiSelect = field.isMultiselect();
  } else if (field instanceof PDFOptionList) {
    info = baseField(field, 'list', field.getSelected());
    info.options = field.getOptions();
    info.multiSelect = field.isMultiselect();
  } else if (field instanceof PDFButton) {
    info = unsupported(field, 'button', 'PDF action buttons are displayed but not executed.');
  } else if (field instanceof PDFSignature) {
    info = unsupported(field, 'signature', 'Existing digital signatures are preserved but cannot be changed.');
  } else {
    info = unsupported(field, 'unsupported', `Unsupported PDF form field type: ${field.constructor.name}.`);
  }
  info.widgets = widgetsFor(doc, field, field instanceof PDFRadioGroup ? field.getOptions() : []);
  if (info.supported && info.widgets.length === 0) {
    info.supported = false;
    info.unsupportedReason = 'This field has no page widget that Folio can display.';
  }
  return info;
}

export function readFormFields(doc: PDFDocument): FormDocumentInfo {
  if (!hasAcroForm(doc)) return { fields: [], hasXfa: false, hasJavaScript: false };
  if (hasXfa(doc)) return { fields: [], hasXfa: true, hasJavaScript: false };
  const form = doc.getForm();
  return {
    fields: form.getFields().map((field) => inspectField(doc, field)),
    hasXfa: false,
    hasJavaScript: false,
  };
}

function invalid(name: string, detail: string): never {
  throw new EngineError('INVALID_OP', `Cannot update form field "${name}": ${detail}`);
}

function validatePatch(field: PDFField | undefined, patch: FormValuePatch): void {
  if (!field) invalid(patch.name, 'field not found.');
  if (field.isReadOnly()) invalid(patch.name, 'field is read-only.');
  const value = patch.value;
  if (field instanceof PDFTextField) {
    if (field.isPassword() || field.isFileSelector() || field.isRichFormatted()) {
      invalid(patch.name, 'this text field type is unsupported.');
    }
    if (typeof value !== 'string') invalid(patch.name, 'expected text.');
    const maxLength = field.getMaxLength();
    if (maxLength !== undefined && value.length > maxLength) invalid(patch.name, `maximum length is ${maxLength}.`);
    return;
  }
  if (field instanceof PDFCheckBox) {
    if (typeof value !== 'boolean') invalid(patch.name, 'expected a checked state.');
    return;
  }
  if (field instanceof PDFRadioGroup) {
    if (typeof value !== 'string') invalid(patch.name, 'expected one radio option.');
    if (value && !field.getOptions().includes(value)) invalid(patch.name, `unknown option "${value}".`);
    return;
  }
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    const values = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null;
    if (!values) invalid(patch.name, 'expected one or more list options.');
    const invalidOption = values.find((item) => !field.getOptions().includes(item));
    if (invalidOption) invalid(patch.name, `unknown option "${invalidOption}".`);
    if (!field.isMultiselect() && values.length > 1) invalid(patch.name, 'field does not allow multiple selections.');
    return;
  }
  invalid(patch.name, 'this field type is unsupported.');
}

function setFieldValue(field: PDFField, value: FormValue): void {
  if (field instanceof PDFTextField) {
    field.setText(value as string);
  } else if (field instanceof PDFCheckBox) {
    if (value) field.check();
    else field.uncheck();
  } else if (field instanceof PDFRadioGroup) {
    if (value) field.select(value as string);
    else field.clear();
  } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    const values = typeof value === 'string' ? [value] : (value as string[]);
    if (values.length === 0) field.clear();
    else field.select(field.isMultiselect() ? values : values[0]!);
  }
}

/** Validate the entire batch before mutating the document. */
export async function applyFormValues(doc: PDFDocument, patches: FormValuePatch[]): Promise<void> {
  if (patches.length === 0) return;
  if (!hasAcroForm(doc)) throw new EngineError('INVALID_OP', 'This document does not contain an AcroForm.');
  if (hasXfa(doc)) throw new EngineError('INVALID_OP', 'XFA forms are view-only and are preserved unchanged.');
  const form = doc.getForm();
  const resolved = patches.map((patch) => ({ patch, field: form.getFieldMaybe(patch.name) }));
  for (const { field, patch } of resolved) validatePatch(field, patch);

  const needsFont = resolved.some(({ field }) =>
    field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList,
  );
  const font = needsFont ? await doc.embedFont(StandardFonts.Helvetica) : null;
  // Preflight WinAnsi encoding before any field value changes. The first forms
  // slice preserves unsupported Unicode input in the UI when Save fails.
  if (font) {
    try {
      for (const { field, patch } of resolved) {
        if (field instanceof PDFTextField) font.encodeText(patch.value as string);
        if (field instanceof PDFDropdown) {
          const values = typeof patch.value === 'string' ? [patch.value] : (patch.value as string[]);
          for (const value of values) font.encodeText(value);
        }
        if (field instanceof PDFOptionList) {
          for (const value of field.getOptions()) font.encodeText(value);
        }
      }
    } catch (error) {
      throw new EngineError(
        'INVALID_OP',
        `Form text cannot be rendered with the bundled Latin font: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  try {
    for (const { field, patch } of resolved) {
      setFieldValue(field!, patch.value);
      if (field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList) {
        field.defaultUpdateAppearances(font!);
      } else if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
        field.defaultUpdateAppearances();
      }
    }
  } catch (error) {
    throw new EngineError(
      'INVALID_OP',
      `Form values could not be rendered safely: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

interface CapturedWidget {
  ref: PDFRef;
}

const actionKey = PDFName.of('A');
const additionalActionsKey = PDFName.of('AA');
const actionTypeKey = PDFName.of('S');
const javaScriptKey = PDFName.of('JS');

/** Find reachable JavaScript action dictionaries, including page annotations and outlines. */
function hasEmbeddedJavaScript(doc: PDFDocument): boolean {
  const pending: unknown[] = [doc.catalog];
  const visited = new Set<object>();
  while (pending.length > 0) {
    const candidate = pending.pop();
    if (candidate instanceof PDFRef) {
      const resolved = doc.context.lookup(candidate);
      if (resolved) pending.push(resolved);
      continue;
    }
    if (!(candidate instanceof PDFDict || candidate instanceof PDFArray) || visited.has(candidate)) continue;
    visited.add(candidate);
    if (candidate instanceof PDFDict) {
      const actionType = doc.context.lookup(candidate.get(actionTypeKey));
      if ((actionType instanceof PDFName && actionType.toString() === '/JavaScript') || candidate.has(javaScriptKey)) {
        return true;
      }
      pending.push(...candidate.values());
    } else {
      pending.push(...candidate.asArray());
    }
  }
  return false;
}

function hasDocumentOrFormActions(doc: PDFDocument, fields: PDFField[]): boolean {
  if (hasEmbeddedJavaScript(doc)) return true;
  const catalog = doc.catalog;
  if (catalog.has(additionalActionsKey)) return true;

  const openAction = doc.context.lookup(catalog.get(PDFName.of('OpenAction')));
  if (openAction instanceof PDFDict && openAction.has(PDFName.of('S'))) return true;

  const names = catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (names?.has(PDFName.of('JavaScript'))) return true;

  const acroForm = catalog.AcroForm();
  if (acroForm?.has(PDFName.of('CO'))) return true;

  for (const page of doc.getPages()) {
    if (page.node.has(additionalActionsKey)) return true;
    const annotations = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    for (const raw of annotations?.asArray() ?? []) {
      const annotation = doc.context.lookup(raw);
      if (annotation instanceof PDFDict && (annotation.has(actionKey) || annotation.has(additionalActionsKey))) {
        return true;
      }
    }
  }

  // Outline items may carry Launch, remote-GoTo, URI, or other actions even
  // when no JavaScript name tree exists. Traverse this known action container
  // without treating unrelated dictionaries that happen to use /A as actions.
  const outlines = catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  if (outlines) {
    const pending: PDFDict[] = [outlines];
    const visited = new Set<PDFDict>();
    while (pending.length > 0) {
      const item = pending.pop()!;
      if (visited.has(item)) continue;
      visited.add(item);
      if (item.has(actionKey) || item.has(additionalActionsKey)) return true;
      for (const key of [PDFName.of('First'), PDFName.of('Next')]) {
        const child = item.lookupMaybe(key, PDFDict);
        if (child) pending.push(child);
      }
    }
  }
  for (const field of fields) {
    let inheritedAction = false;
    field.acroField.ascend((node) => {
      if (node.dict.has(actionKey) || node.dict.has(additionalActionsKey)) inheritedAction = true;
    });
    if (inheritedAction) return true;
    for (const widget of field.acroField.getWidgets()) {
      if (widget.dict.has(actionKey) || widget.dict.has(additionalActionsKey)) return true;
    }
  }
  return false;
}

function widgetRef(doc: PDFDocument, field: PDFField, widget: PDFWidgetAnnotation): PDFRef | null {
  const direct = doc.context.getObjectRef(widget.dict);
  if (direct) return direct;
  // A terminal field can also be its sole widget, in which case the field ref
  // is the annotation ref stored on the page.
  if (field.acroField.getWidgets().length === 1 && field.acroField.dict === widget.dict) return field.ref;
  return null;
}

function annotationPagesForRef(doc: PDFDocument, ref: PDFRef): number[] {
  const pages: number[] = [];
  for (const [pageIndex, page] of doc.getPages().entries()) {
    const annotations = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annotations) continue;
    if (annotations.asArray().some((candidate) => candidate instanceof PDFRef && candidate.toString() === ref.toString())) {
      pages.push(pageIndex);
    }
  }
  return pages;
}

function hasCurrentAppearance(field: PDFField, widget: PDFWidgetAnnotation): boolean {
  const appearances = widget.AP();
  if (!appearances) return false;
  const normal = appearances.get(PDFName.of('N'));
  if (normal instanceof PDFRef) return true;
  if (!(normal instanceof PDFDict) || !(field instanceof PDFCheckBox || field instanceof PDFRadioGroup)) {
    return false;
  }
  const value = field.acroField.getValue();
  return normal.get(value) instanceof PDFRef || normal.get(PDFName.of('Off')) instanceof PDFRef;
}

/**
 * Flatten a supported AcroForm in-place using its current appearance streams.
 * Callers that need transactional behavior must pass a cloned PDFDocument.
 */
export function flattenForm(doc: PDFDocument): void {
  if (!hasAcroForm(doc)) throw new EngineError('INVALID_OP', 'This document does not contain an AcroForm.');
  if (hasXfa(doc)) throw new EngineError('INVALID_OP', 'XFA forms cannot be flattened safely.');

  const form = doc.getForm();
  const fields = form.getFields();
  if (fields.length === 0) throw new EngineError('INVALID_OP', 'This document does not contain form fields.');
  if (hasDocumentOrFormActions(doc, fields)) {
    throw new EngineError('INVALID_OP', 'Forms with embedded JavaScript or actions cannot be flattened safely.');
  }

  const captured: CapturedWidget[] = [];
  for (const field of fields) {
    const info = inspectField(doc, field);
    if (!info.supported) {
      throw new EngineError(
        'INVALID_OP',
        `Cannot flatten form field "${field.getName()}": ${info.unsupportedReason ?? 'unsupported field type.'}`,
      );
    }
    for (const widget of field.acroField.getWidgets()) {
      const ref = widgetRef(doc, field, widget);
      if (!ref) {
        throw new EngineError('INVALID_OP', `Cannot flatten form field "${field.getName()}": widget annotation reference is missing.`);
      }
      const annotationPages = annotationPagesForRef(doc, ref);
      if (annotationPages.length !== 1) {
        throw new EngineError(
          'INVALID_OP',
          `Cannot flatten form field "${field.getName()}": widget must occur in exactly one page annotation array.`,
        );
      }
      const declaredPage = widget.P();
      if (declaredPage) {
        const declaredIndex = doc.getPages().findIndex((page) => page.ref.toString() === declaredPage.toString());
        if (declaredIndex !== annotationPages[0]) {
          throw new EngineError(
            'INVALID_OP',
            `Cannot flatten form field "${field.getName()}": widget page reference does not match its annotation page.`,
          );
        }
      }
      if (!hasCurrentAppearance(field, widget)) {
        throw new EngineError('INVALID_OP', `Cannot flatten form field "${field.getName()}": current appearance is missing.`);
      }
      captured.push({ ref });
    }
  }

  try {
    form.flatten({ updateFieldAppearances: false });
  } catch (error) {
    throw new EngineError(
      'INVALID_OP',
      `Form could not be flattened safely: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // pdf-lib 1.17.1 removes field objects but can leave their now-dangling
  // widget refs in page /Annots arrays. Remove only the refs captured above so
  // unrelated annotations remain untouched.
  const refs = new Set(captured.map((widget) => widget.ref.toString()));
  for (const page of doc.getPages()) {
    const annotations = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annotations) continue;
    for (let index = annotations.size() - 1; index >= 0; index--) {
      const candidate = annotations.get(index);
      if (candidate instanceof PDFRef && refs.has(candidate.toString())) annotations.remove(index);
    }
    if (annotations.size() === 0) page.node.delete(PDFName.of('Annots'));
  }

  doc.catalog.delete(PDFName.of('AcroForm'));
}

/** Verify a serialized flattened output has neither controls nor dangling annotations. */
export function assertFlattenedForm(doc: PDFDocument): void {
  if (hasAcroForm(doc)) {
    throw new EngineError('INTERNAL', 'Flattened-copy verification found a remaining AcroForm. No file was written.');
  }
  for (const page of doc.getPages()) {
    const annotations = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annotations) continue;
    for (const raw of annotations.asArray()) {
      const annotation = doc.context.lookup(raw);
      if (!(annotation instanceof PDFDict)) {
        throw new EngineError('INTERNAL', 'Flattened-copy verification found a dangling or malformed annotation. No file was written.');
      }
      if (annotation.get(PDFName.of('Subtype'))?.toString() === '/Widget') {
        throw new EngineError('INTERNAL', 'Flattened-copy verification found a remaining form widget. No file was written.');
      }
    }
  }
}
