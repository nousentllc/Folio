import { useEffect, useMemo, useRef } from 'react';
import type { PageViewport } from 'pdfjs-dist';
import type { FormFieldInfo, FormValue } from '../../shared/models';
import * as pdf from '../pdfService';
import { useStore } from '../store';

interface Props {
  tabId: string;
  pageIndex: number;
  viewport: PageViewport;
  editable: boolean;
  docVersion: number;
}

interface WidgetAnnotation {
  id: string;
  subtype?: string;
  fieldName?: string;
  fieldType?: string;
  readOnly?: boolean;
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  combo?: boolean;
  multiSelect?: boolean;
  buttonValue?: string;
  rect?: number[];
}

function widgetOption(annotation: WidgetAnnotation, field: FormFieldInfo, pageIndex: number): string | undefined {
  if (!annotation.rect || annotation.rect.length < 4) return undefined;
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = annotation.rect;
  const centerX = (x1 + x2) / 2;
  const centerY = (y1 + y2) / 2;
  let best: { distance: number; option?: string } | null = null;
  for (const widget of field.widgets) {
    if (widget.pageIndex !== pageIndex || !widget.option) continue;
    const wx = widget.rect.x + widget.rect.w / 2;
    const wy = widget.rect.y + widget.rect.h / 2;
    const distance = Math.hypot(centerX - wx, centerY - wy);
    if (!best || distance < best.distance) best = { distance, option: widget.option };
  }
  return best && best.distance <= 4 ? best.option : undefined;
}

function draftFor(tabId: string, field: FormFieldInfo): FormValue {
  const tab = useStore.getState().tabs.find((candidate) => candidate.id === tabId);
  return tab?.formDrafts[field.name] ?? field.value;
}

function seedStorage(
  tabId: string,
  pageIndex: number,
  annotations: WidgetAnnotation[],
  fields: Map<string, FormFieldInfo>,
): void {
  const storage = pdf.getDocumentProxy(tabId).annotationStorage;
  for (const annotation of annotations) {
    const field = annotation.fieldName ? fields.get(annotation.fieldName) : undefined;
    if (!field) continue;
    const value = draftFor(tabId, field);
    if (field.kind === 'radio') {
      const option = widgetOption(annotation, field, pageIndex);
      storage.setValue(annotation.id, { value: option !== undefined && value === option });
    } else {
      storage.setValue(annotation.id, { value });
    }
  }
}

function valueFromControl(
  target: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  annotation: WidgetAnnotation,
  field: FormFieldInfo,
  pageIndex: number,
): FormValue | undefined {
  if (field.kind === 'text' && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
    return target.value;
  }
  if (field.kind === 'checkbox' && target instanceof HTMLInputElement) return target.checked;
  if (field.kind === 'radio' && target instanceof HTMLInputElement && target.checked) {
    return widgetOption(annotation, field, pageIndex);
  }
  if ((field.kind === 'dropdown' || field.kind === 'list') && target instanceof HTMLSelectElement) {
    return Array.from(target.selectedOptions).map((option) => option.value);
  }
  return undefined;
}

function syncRenderedControl(
  target: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  annotation: WidgetAnnotation,
  field: FormFieldInfo,
  pageIndex: number,
  value: FormValue,
): void {
  if (field.kind === 'text' && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
    const next = typeof value === 'string' ? value : '';
    if (target.value !== next) {
      target.value = next;
      // pdf.js keeps a private formattedValue initialized from the old AP
      // stream. Its own non-bubbling input listener clears that cache so an
      // empty programmatic draft cannot snap back on blur.
      target.dispatchEvent(new Event('input'));
    }
    return;
  }
  if (field.kind === 'checkbox' && target instanceof HTMLInputElement) {
    target.checked = value === true;
    return;
  }
  if (field.kind === 'radio' && target instanceof HTMLInputElement) {
    target.checked = widgetOption(annotation, field, pageIndex) === value;
    return;
  }
  if ((field.kind === 'dropdown' || field.kind === 'list') && target instanceof HTMLSelectElement) {
    const selected = new Set(typeof value === 'string' ? [value] : Array.isArray(value) ? value : []);
    for (const option of target.options) option.selected = selected.has(option.value);
  }
}

function cssRect(field: FormFieldInfo, pageIndex: number, viewport: PageViewport) {
  return field.widgets
    .filter((widget) => widget.pageIndex === pageIndex)
    .map((widget) => {
      const rect = widget.rect;
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([
        rect.x,
        rect.y,
        rect.x + rect.w,
        rect.y + rect.h,
      ]) as [number, number, number, number];
      return {
        id: widget.id,
        left: Math.min(x1, x2),
        top: Math.min(y1, y2),
        width: Math.abs(x2 - x1),
        height: Math.abs(y2 - y1),
      };
    });
}

const inertLinkService = {
  eventBus: null,
  externalLinkEnabled: false,
  getDestinationHash: () => '',
  getAnchorUrl: () => '',
  goToDestination: () => undefined,
  goToPage: () => undefined,
  executeNamedAction: () => undefined,
  executeSetOCGState: () => undefined,
  cachePageRef: () => undefined,
  addLinkAttributes: () => undefined,
  isPageVisible: () => true,
  isPageCached: () => true,
};

export function FormLayer({ tabId, pageIndex, viewport, editable, docVersion }: Props): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null);
  const form = useStore((state) => state.tabs.find((tab) => tab.id === tabId)?.form);
  const fields = useMemo(() => form?.fields ?? [], [form]);
  const unsupported = fields.filter((field) => !field.supported && field.widgets.some((widget) => widget.pageIndex === pageIndex));

  useEffect(() => {
    let canceled = false;
    let detach = () => undefined;
    const layer = layerRef.current;
    if (!layer || fields.length === 0) return;
    layer.textContent = '';

    void (async () => {
      const page = await pdf.getPage(tabId, pageIndex);
      const document = pdf.getDocumentProxy(tabId);
      const annotations = (await page.getAnnotations({ intent: 'display' })) as WidgetAnnotation[];
      const byName = new Map(fields.map((field) => [field.name, field]));
      const supported = annotations.filter((annotation) => {
        if (annotation.subtype !== 'Widget' || !annotation.fieldName) return false;
        const field = byName.get(annotation.fieldName);
        return field?.supported === true;
      });
      if (canceled || supported.length === 0) return;
      seedStorage(tabId, pageIndex, supported, byName);
      const byId = new Map(supported.map((annotation) => [annotation.id, annotation]));
      const layerViewport = viewport.clone({ dontFlip: true });
      const annotationLayer = new pdf.pdfjs.AnnotationLayer({
        div: layer,
        page,
        viewport: layerViewport,
        accessibilityManager: null,
        annotationCanvasMap: null,
        annotationEditorUIManager: null,
        structTreeLayer: null,
      });
      await annotationLayer.render({
        div: layer,
        page,
        viewport: layerViewport,
        annotations: supported,
        annotationStorage: document.annotationStorage,
        renderForms: true,
        enableScripting: false,
        hasJSActions: form?.hasJavaScript ?? false,
        fieldObjects: await document.getFieldObjects(),
        linkService: inertLinkService as never,
      });
      if (canceled) return;
      for (const target of layer.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')) {
        const id = target.dataset.elementId;
        const annotation = id ? byId.get(id) : undefined;
        const field = annotation?.fieldName ? byName.get(annotation.fieldName) : undefined;
        if (annotation && field) syncRenderedControl(target, annotation, field, pageIndex, draftFor(tabId, field));
      }
      layer.classList.toggle('disabled', !editable);

      const onChange = (event: Event) => {
        const target = event.target;
        if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
        const id = target.dataset.elementId;
        const annotation = id ? byId.get(id) : undefined;
        const field = annotation?.fieldName ? byName.get(annotation.fieldName) : undefined;
        if (!annotation || !field || field.readOnly || !field.supported) return;
        const value = valueFromControl(target, annotation, field, pageIndex);
        if (value !== undefined) useStore.getState().setFormValue(tabId, field.name, value);
      };
      layer.addEventListener('input', onChange);
      layer.addEventListener('change', onChange);
      detach = () => {
        layer.removeEventListener('input', onChange);
        layer.removeEventListener('change', onChange);
      };
      window.folio.smokeEvent('forms-rendered');
    })().catch((error: unknown) => {
      window.folio.log('error', 'forms.render', { pageIndex, message: String(error) });
    });

    return () => {
      canceled = true;
      detach();
      layer.textContent = '';
    };
  }, [tabId, pageIndex, viewport, editable, docVersion, fields, form?.hasJavaScript]);

  return (
    <>
      <div ref={layerRef} className="annotationLayer form-layer" />
      <div className="form-unsupported-overlay">
        {unsupported.flatMap((field) =>
          cssRect(field, pageIndex, viewport).map((rect) => (
            <div
              key={`${field.name}:${rect.id}`}
              className="form-unsupported-widget"
              style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
              title={`${field.name}: ${field.unsupportedReason ?? 'Unsupported form field'}`}
            />
          )),
        )}
      </div>
    </>
  );
}
