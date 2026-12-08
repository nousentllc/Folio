import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRef,
  PDFString,
  StandardFonts,
  rgb,
} from 'pdf-lib';
import {
  EngineError,
  applyFormValues,
  deletePages,
  duplicatePages,
  extractPages,
  insertBlankPage,
  insertFromPdf,
  loadPdf,
  mergeDocuments,
  readFormFields,
  reorderPages,
  rotatePages,
} from '../src/main/engine';
import { flattenForm } from '../src/main/engine/forms';
import * as sessions from '../src/main/sessions';
import { makePdf } from './helpers';

async function makeFormsPdf(options: { includeButton?: boolean } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  const control = {
    borderColor: rgb(0.4, 0.45, 0.55),
    backgroundColor: rgb(0.97, 0.98, 1),
    borderWidth: 1,
    font,
  };

  const name = form.createTextField('applicant.name');
  name.enableRequired();
  name.setMaxLength(60);
  name.setText('Ada Lovelace');
  name.addToPage(page, { x: 180, y: 660, width: 300, height: 26, ...control });

  const record = form.createTextField('record.id');
  record.setText('FOLIO-0042');
  record.enableReadOnly();
  record.addToPage(page, { x: 180, y: 620, width: 180, height: 26, ...control });

  const notes = form.createTextField('applicant.notes');
  notes.enableMultiline();
  notes.setText('Local review requested.');
  notes.addToPage(page, { x: 180, y: 520, width: 300, height: 72, ...control });

  const accepted = form.createCheckBox('terms.accepted');
  accepted.addToPage(page, { x: 180, y: 480, width: 20, height: 20, ...control });

  const contact = form.createRadioGroup('contact.method');
  contact.addOptionToPage('Email', page, { x: 180, y: 430, width: 18, height: 18, ...control });
  contact.addOptionToPage('Phone', page, { x: 270, y: 430, width: 18, height: 18, ...control });
  contact.select('Email');

  const state = form.createDropdown('address.state');
  state.setOptions(['Illinois', 'Texas', 'Wisconsin']);
  state.select('Illinois');
  state.addToPage(page, { x: 180, y: 380, width: 180, height: 26, ...control });

  const interests = form.createOptionList('interests');
  interests.setOptions(['Research', 'Compliance', 'Operations']);
  interests.enableMultiselect();
  interests.select(['Research', 'Compliance']);
  interests.addToPage(page, { x: 180, y: 260, width: 220, height: 90, ...control });

  if (options.includeButton !== false) {
    const button = form.createButton('actions.submit');
    button.addToPage('Submit', page, { x: 180, y: 210, width: 120, height: 28, ...control });
  }
  form.updateFieldAppearances(font);
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

function expectInvalid(promise: Promise<unknown>): Promise<void> {
  return expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof EngineError && error.code === 'INVALID_OP',
  );
}

describe('AcroForm inspection', () => {
  it('does not create an AcroForm while inspecting a form-less PDF', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    expect(doc.catalog.AcroForm()).toBeUndefined();
    expect(readFormFields(doc)).toEqual({ fields: [], hasXfa: false, hasJavaScript: false });
    expect(doc.catalog.AcroForm()).toBeUndefined();
  });

  it('reports XFA without deleting or converting it', async () => {
    const doc = await loadPdf(await makeFormsPdf());
    const acroForm = doc.catalog.AcroForm()!;
    acroForm.set(PDFName.of('XFA'), PDFString.of('preserve-this-xfa-payload'));
    const before = acroForm.get(PDFName.of('XFA'))?.toString();
    expect(readFormFields(doc)).toEqual({ fields: [], hasXfa: true, hasJavaScript: false });
    expect(doc.catalog.AcroForm()?.get(PDFName.of('XFA'))?.toString()).toBe(before);
  });

  it('enumerates values, flags, options, widgets, and unsupported controls', async () => {
    const info = readFormFields(await loadPdf(await makeFormsPdf()));
    expect(info.fields).toHaveLength(8);
    const byName = new Map(info.fields.map((field) => [field.name, field]));
    expect(byName.get('applicant.name')).toMatchObject({ kind: 'text', value: 'Ada Lovelace', required: true, supported: true });
    expect(byName.get('record.id')).toMatchObject({ kind: 'text', value: 'FOLIO-0042', readOnly: true });
    expect(byName.get('applicant.notes')).toMatchObject({ kind: 'text', multiline: true });
    expect(byName.get('terms.accepted')).toMatchObject({ kind: 'checkbox', value: false });
    expect(byName.get('contact.method')).toMatchObject({ kind: 'radio', value: 'Email', options: ['Email', 'Phone'] });
    expect(byName.get('address.state')).toMatchObject({ kind: 'dropdown', value: ['Illinois'] });
    expect(byName.get('interests')).toMatchObject({ kind: 'list', value: ['Research', 'Compliance'], multiSelect: true });
    expect(byName.get('actions.submit')).toMatchObject({ kind: 'button', supported: false });
    expect(byName.get('contact.method')?.widgets.map((widget) => widget.option)).toEqual(['Email', 'Phone']);
    const nameWidget = byName.get('applicant.name')?.widgets[0];
    expect(nameWidget?.pageIndex).toBe(0);
    expect(nameWidget?.rect.x).toBeCloseTo(179.5, 1);
    expect(nameWidget?.rect.w).toBeCloseTo(301, 1);
  });
});

describe('AcroForm updates', () => {
  it('fills every supported kind and persists values plus appearances', async () => {
    const doc = await loadPdf(await makeFormsPdf());
    await applyFormValues(doc, [
      { name: 'applicant.name', value: 'Grace Hopper' },
      { name: 'applicant.notes', value: 'Verified locally.' },
      { name: 'terms.accepted', value: true },
      { name: 'contact.method', value: 'Phone' },
      { name: 'address.state', value: ['Texas'] },
      { name: 'interests', value: ['Operations'] },
    ]);
    const reloaded = await loadPdf(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
    const form = reloaded.getForm();
    expect(form.getTextField('applicant.name').getText()).toBe('Grace Hopper');
    expect(form.getTextField('applicant.notes').getText()).toBe('Verified locally.');
    expect(form.getCheckBox('terms.accepted').isChecked()).toBe(true);
    expect(form.getRadioGroup('contact.method').getSelected()).toBe('Phone');
    expect(form.getDropdown('address.state').getSelected()).toEqual(['Texas']);
    expect(form.getOptionList('interests').getSelected()).toEqual(['Operations']);
    for (const name of ['applicant.name', 'terms.accepted', 'contact.method', 'address.state', 'interests']) {
      const field = form.getField(name);
      expect(field.acroField.getWidgets().every((widget) => widget.AP() instanceof PDFDict)).toBe(true);
    }
  });

  it('validates a complete batch before changing any field', async () => {
    const doc = await loadPdf(await makeFormsPdf());
    await expectInvalid(applyFormValues(doc, [
      { name: 'applicant.name', value: 'Should not stick' },
      { name: 'record.id', value: 'READONLY' },
    ]));
    expect(doc.getForm().getTextField('applicant.name').getText()).toBe('Ada Lovelace');
  });

  it('rejects unknown, unsupported, invalid-option, overlength, and unsupported Unicode values', async () => {
    const cases = [
      [{ name: 'missing.field', value: 'x' }],
      [{ name: 'actions.submit', value: 'x' }],
      [{ name: 'contact.method', value: 'Carrier pigeon' }],
      [{ name: 'applicant.name', value: 'x'.repeat(61) }],
      [{ name: 'applicant.name', value: 'Grace Ω' }],
    ] as const;
    for (const patches of cases) {
      const doc = await loadPdf(await makeFormsPdf());
      await expectInvalid(applyFormValues(doc, [...patches]));
    }
  });
});

describe('AcroForm flattening', () => {
  it('bakes supported current appearances, removes widgets, and preserves unrelated annotations', async () => {
    const doc = await loadPdf(await makeFormsPdf({ includeButton: false }));
    await applyFormValues(doc, [
      { name: 'applicant.name', value: 'Grace Hopper' },
      { name: 'terms.accepted', value: true },
    ]);
    const page = doc.getPage(0);
    const note = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Text',
      Rect: [30, 30, 50, 50],
      Contents: PDFString.of('Preserve this note'),
    });
    const noteRef = doc.context.register(note);
    page.node.addAnnot(noteRef);

    flattenForm(doc);
    const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
    const reloaded = await loadPdf(bytes);
    expect(reloaded.catalog.AcroForm()).toBeUndefined();

    const annotations = reloaded.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    expect(annotations?.size()).toBe(1);
    expect(annotations?.get(0)?.toString()).toBe(noteRef.toString());
    const preserved = annotations?.lookup(0, PDFDict);
    expect(preserved?.get(PDFName.of('Subtype'))?.toString()).toBe('/Text');
    expect(preserved?.lookup(PDFName.of('Contents'), PDFString).decodeText()).toBe('Preserve this note');

    for (const raw of annotations?.asArray() ?? []) {
      expect(raw).toBeInstanceOf(PDFRef);
      expect(reloaded.context.lookup(raw)).toBeDefined();
    }
    const resources = reloaded.getPage(0).node.Resources();
    const xObjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    expect(xObjects?.keys().some((key) => key.decodeText().startsWith('FlatWidget'))).toBe(true);
  });

  it('accepts supported read-only fields but rejects unsupported controls', async () => {
    const supported = await loadPdf(await makeFormsPdf({ includeButton: false }));
    expect(() => flattenForm(supported)).not.toThrow();

    const button = await loadPdf(await makeFormsPdf());
    expect(() => flattenForm(button)).toThrowError(/actions\.submit.*displayed but not executed/i);

    const signatureSource = await loadPdf(await makeFormsPdf({ includeButton: false }));
    const signature = signatureSource.getForm().getTextField('applicant.name');
    signature.acroField.dict.set(PDFName.of('FT'), PDFName.of('Sig'));
    const signatureBytes = await signatureSource.save({ useObjectStreams: false, updateFieldAppearances: false });
    const signatureDoc = await loadPdf(signatureBytes);
    expect(() => flattenForm(signatureDoc)).toThrowError(/digital signatures.*cannot be changed/i);
  });

  it('rejects XFA, actions, and missing current appearances before flattening', async () => {
    const xfa = await loadPdf(await makeFormsPdf({ includeButton: false }));
    xfa.catalog.AcroForm()!.set(PDFName.of('XFA'), PDFString.of('preserve-xfa'));
    expect(() => flattenForm(xfa)).toThrowError(/XFA forms cannot be flattened/i);

    const scripted = await loadPdf(await makeFormsPdf({ includeButton: false }));
    scripted.catalog.set(PDFName.of('AA'), scripted.context.obj({
      WC: scripted.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert("no")') }),
    }));
    expect(() => flattenForm(scripted)).toThrowError(/JavaScript or actions/i);

    const missingAppearance = await loadPdf(await makeFormsPdf({ includeButton: false }));
    const fieldCount = missingAppearance.getForm().getFields().length;
    missingAppearance.getForm().getTextField('applicant.name').acroField.getWidgets()[0]!.dict.delete(PDFName.of('AP'));
    expect(() => flattenForm(missingAppearance)).toThrowError(/applicant\.name.*appearance is missing/i);
    expect(missingAppearance.catalog.AcroForm()).toBeDefined();
    expect(missingAppearance.getForm().getFields()).toHaveLength(fieldCount);
  });

  it('rejects actions inherited from ancestor fields and JavaScript page annotations', async () => {
    const inherited = await loadPdf(await makeFormsPdf({ includeButton: false }));
    const parent = inherited.getForm().getTextField('applicant.name').acroField.getParent();
    expect(parent).toBeDefined();
    parent!.dict.set(PDFName.of('AA'), inherited.context.obj({
      K: inherited.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert("no")') }),
    }));
    expect(() => flattenForm(inherited)).toThrowError(/JavaScript or actions/i);
    expect(inherited.catalog.AcroForm()).toBeDefined();

    const annotated = await loadPdf(await makeFormsPdf({ includeButton: false }));
    const link = annotated.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [30, 30, 90, 50],
      A: { S: 'JavaScript', JS: PDFString.of('app.alert("no")') },
    });
    annotated.getPage(0).node.addAnnot(annotated.context.register(link));
    expect(() => flattenForm(annotated)).toThrowError(/JavaScript or actions/i);
    expect(annotated.catalog.AcroForm()).toBeDefined();

    const launching = await loadPdf(await makeFormsPdf({ includeButton: false }));
    const launchLink = launching.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [30, 30, 90, 50],
      A: { S: 'Launch', F: PDFString.of('payload.exe') },
    });
    launching.getPage(0).node.addAnnot(launching.context.register(launchLink));
    expect(() => flattenForm(launching)).toThrowError(/JavaScript or actions/i);
    expect(launching.catalog.AcroForm()).toBeDefined();

    const outlined = await loadPdf(await makeFormsPdf({ includeButton: false }));
    const outlineItem = outlined.context.obj({
      Title: PDFString.of('Launch payload'),
      A: { S: 'Launch', F: PDFString.of('payload.exe') },
    });
    const outlineRef = outlined.context.register(outlineItem);
    outlined.catalog.set(PDFName.of('Outlines'), outlined.context.register(outlined.context.obj({
      Type: 'Outlines', First: outlineRef, Last: outlineRef, Count: 1,
    })));
    expect(() => flattenForm(outlined)).toThrowError(/JavaScript or actions/i);
    expect(outlined.catalog.AcroForm()).toBeDefined();
  });

  it('rejects a widget whose declared page disagrees with its annotation array', async () => {
    const mismatched = await loadPdf(await makeFormsPdf({ includeButton: false }));
    mismatched.addPage([612, 792]);
    const widget = mismatched.getForm().getTextField('applicant.name').acroField.getWidgets()[0]!;
    widget.dict.set(PDFName.of('P'), mismatched.getPage(1).ref);
    expect(() => flattenForm(mismatched)).toThrowError(/page reference does not match its annotation page/i);
    expect(mismatched.catalog.AcroForm()).toBeDefined();
    const annotations = mismatched.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    expect(annotations?.asArray().every((item) => mismatched.context.lookup(item) instanceof PDFDict)).toBe(true);
  });
});

describe('form-safe structural edits', () => {
  it('blocks page-copy operations but allows rotation and blank-page insertion', async () => {
    const bytes = await makeFormsPdf();
    await expectInvalid(reorderPages(await loadPdf(bytes), [0]));
    const deleteDoc = await loadPdf(bytes);
    expect(() => deletePages(deleteDoc, [0])).toThrow(EngineError);
    await expectInvalid(duplicatePages(await loadPdf(bytes), [0]));
    await expectInvalid(extractPages(await loadPdf(bytes), [0]));
    await expectInvalid(mergeDocuments([bytes, await makePdf(1)]));
    const plain = await loadPdf(await makePdf(1));
    await expectInvalid(insertFromPdf(plain, 1, bytes));

    const compatible = await loadPdf(bytes);
    rotatePages(compatible, [0], 90);
    insertBlankPage(compatible, 0, 612, 792);
    const info = readFormFields(compatible);
    expect(info.fields).toHaveLength(8);
    expect(info.fields.find((field) => field.name === 'applicant.name')?.widgets[0]?.pageIndex).toBe(1);
  });
});

describe('form session persistence', () => {
  let temp: string;

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-forms-test-'));
    await sessions.setRecoveryDir(path.join(temp, 'recovery'));
  });

  it('saves a completed copy without changing the source and establishes a new baseline', async () => {
    const source = path.join(temp, 'source.pdf');
    const target = path.join(temp, 'completed.pdf');
    const original = await makeFormsPdf();
    await fs.writeFile(source, original);
    const opened = await sessions.openSession(source);
    const result = await sessions.saveSession(opened.session.id, {
      targetPath: target,
      overwrite: false,
      annotations: [],
      formValues: [
        { name: 'applicant.name', value: 'Grace Hopper' },
        { name: 'terms.accepted', value: true },
      ],
    });
    expect(new Uint8Array(await fs.readFile(source))).toEqual(original);
    expect((await PDFDocument.load(result.bytes)).getForm().getTextField('applicant.name').getText()).toBe('Grace Hopper');
    expect(sessions.getFormInfo(opened.session.id).fields.find((field) => field.name === 'terms.accepted')?.value).toBe(true);
    expect(await sessions.listRecoverable()).toEqual([]);
  });

  it('journals and restores pending form values without modifying the source', async () => {
    const source = path.join(temp, 'source.pdf');
    const original = await makeFormsPdf();
    await fs.writeFile(source, original);
    const opened = await sessions.openSession(source);
    await sessions.journalFormValues(opened.session.id, [{ name: 'applicant.name', value: 'Pending value' }]);
    const entries = await sessions.listRecoverable();
    expect(entries[0]?.formValues).toEqual([{ name: 'applicant.name', value: 'Pending value' }]);
    const restored = await sessions.recoverSession(opened.session.id);
    expect(restored.formValues).toEqual([{ name: 'applicant.name', value: 'Pending value' }]);
    expect(new Uint8Array(await fs.readFile(source))).toEqual(original);
  });

  it('exports a flattened copy while retaining the open session, source, drafts, and recovery journal', async () => {
    const source = path.join(temp, 'fillable.pdf');
    const target = path.join(temp, 'flattened.pdf');
    const original = await makeFormsPdf({ includeButton: false });
    await fs.writeFile(source, original);
    const opened = await sessions.openSession(source);
    const pending = [{ name: 'applicant.name', value: 'Grace Hopper' }] as const;
    await sessions.journalFormValues(opened.session.id, [...pending]);

    const result = await sessions.flattenFormCopy(opened.session.id, {
      targetPath: target,
      formValues: [...pending],
      annotations: [{
        kind: 'note',
        pageIndex: 0,
        x: 40,
        y: 40,
        contents: 'Pending note remains an annotation',
        color: [1, 0.8, 0],
        author: 'Tester',
      }],
    });

    expect(result.path).toBe(target);
    expect(new Uint8Array(await fs.readFile(source))).toEqual(original);
    expect(sessions.sessionInfo(opened.session.id).path).toBe(source);
    expect(sessions.getFormInfo(opened.session.id).fields.find((field) => field.name === 'applicant.name')?.value)
      .toBe('Ada Lovelace');
    expect((await sessions.listRecoverable())[0]?.formValues).toEqual([...pending]);

    const flattened = await loadPdf(new Uint8Array(await fs.readFile(target)));
    expect(flattened.catalog.AcroForm()).toBeUndefined();
    const annotations = flattened.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    expect(annotations?.size()).toBe(1);
    expect(annotations?.lookup(0, PDFDict).get(PDFName.of('Subtype'))?.toString()).toBe('/Text');
    const xObjects = flattened.getPage(0).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    expect(xObjects?.keys().some((key) => key.decodeText().startsWith('FlatWidget'))).toBe(true);
  });

  it('refuses source replacement and unsupported flattening without writing a target', async () => {
    const supportedSource = path.join(temp, 'supported.pdf');
    const supportedBytes = await makeFormsPdf({ includeButton: false });
    await fs.writeFile(supportedSource, supportedBytes);
    const supported = await sessions.openSession(supportedSource);
    await expectInvalid(sessions.flattenFormCopy(supported.session.id, {
      targetPath: supportedSource,
      annotations: [],
      formValues: [],
    }));
    expect(new Uint8Array(await fs.readFile(supportedSource))).toEqual(supportedBytes);

    const unsupportedSource = path.join(temp, 'unsupported.pdf');
    const unsupportedTarget = path.join(temp, 'should-not-exist.pdf');
    await fs.writeFile(unsupportedSource, await makeFormsPdf());
    const unsupported = await sessions.openSession(unsupportedSource);
    await expectInvalid(sessions.flattenFormCopy(unsupported.session.id, {
      targetPath: unsupportedTarget,
      annotations: [],
      formValues: [],
    }));
    await expect(fs.stat(unsupportedTarget)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
