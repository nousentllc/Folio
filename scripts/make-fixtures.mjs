// Generates the representative test-document corpus into tests/fixtures/.
// Fixtures are generated, not committed (see .gitignore).
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'fixtures');
fs.mkdirSync(outDir, { recursive: true });

const LOREM =
  'This Agreement is made between the parties for the lease of the described premises. ' +
  'The lessee shall pay rental on the schedule set out herein, and shall conduct energy ' +
  'operations in a workmanlike manner consistent with prudent field practice. Title to the ' +
  'lands remains subject to the reservations of record. The quick brown fox jumps over the lazy dog.';

function wrap(text, width) {
  const words = text.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).length > width) {
      lines.push(line.trim());
      line = w;
    } else {
      line += ' ' + w;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

async function makeSample() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  doc.setTitle('Folio sample: Surface Lease Agreement');
  doc.setAuthor('Folio Fixtures');

  for (let i = 0; i < 12; i++) {
    const landscape = i === 5 || i === 6;
    const page = doc.addPage(landscape ? [792, 612] : [612, 792]);
    const { width, height } = page.getSize();
    page.drawText(`SECTION ${i + 1}`, { x: 56, y: height - 72, size: 20, font: bold, color: rgb(0.1, 0.12, 0.18) });
    page.drawText(`Surface Lease Agreement — page ${i + 1} of 12`, {
      x: 56, y: height - 96, size: 10, font, color: rgb(0.4, 0.42, 0.48),
    });
    let y = height - 130;
    for (let para = 0; para < (landscape ? 3 : 5); para++) {
      for (const line of wrap(LOREM, landscape ? 110 : 82)) {
        page.drawText(line, { x: 56, y, size: 11, font, color: rgb(0.15, 0.16, 0.2) });
        y -= 15;
      }
      y -= 10;
    }
    page.drawText(`${i + 1}`, { x: width / 2 - 4, y: 36, size: 10, font });
    if (i === 8) page.setRotation(degrees(90));
  }
  fs.writeFileSync(path.join(outDir, 'sample.pdf'), await doc.save({ useObjectStreams: false }));
}

async function makeSmall() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.setTitle('Folio attachment fixture');
  for (let i = 0; i < 3; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Attachment ${String.fromCharCode(65 + i)}`, { x: 56, y: 700, size: 24, font });
    page.drawText('Exhibit content for insertion and merge testing.', { x: 56, y: 660, size: 12, font });
  }
  fs.writeFileSync(path.join(outDir, 'attachment.pdf'), await doc.save({ useObjectStreams: false }));
}

async function makeDamaged() {
  const good = fs.readFileSync(path.join(outDir, 'sample.pdf'));
  fs.writeFileSync(path.join(outDir, 'damaged.pdf'), good.subarray(0, 400));
}

async function makeScanned() {
  const canvas = createCanvas(1275, 1650);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#111';
  ctx.font = 'bold 54px Arial';
  ctx.fillText('FOLIO OCR FIXTURE', 120, 180);
  ctx.font = '32px Arial';
  ctx.fillText('Scanned lease records become searchable locally.', 120, 260);
  ctx.fillText('Parcel Alpha 42 — Energy Operations Agreement', 120, 325);
  ctx.fillText('No cloud service receives this document.', 120, 390);

  const doc = await PDFDocument.create();
  const image = await doc.embedPng(await canvas.encode('png'));
  const page = doc.addPage([612, 792]);
  page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
  fs.writeFileSync(path.join(outDir, 'scanned.pdf'), await doc.save({ useObjectStreams: false }));
}

async function makeForms({ includeButton = true, filename = 'forms.pdf' } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  doc.setTitle('Folio AcroForm fixture');
  doc.setAuthor('Folio Fixtures');

  page.drawText('FOLIO APPLICATION FORM', { x: 54, y: 738, size: 20, font: bold, color: rgb(0.1, 0.15, 0.24) });
  page.drawText('Interactive AcroForm acceptance fixture', { x: 54, y: 716, size: 10, font, color: rgb(0.42, 0.46, 0.54) });

  const label = (text, y) => page.drawText(text, { x: 56, y: y + 6, size: 10, font, color: rgb(0.18, 0.2, 0.25) });
  const control = {
    borderColor: rgb(0.48, 0.54, 0.65),
    backgroundColor: rgb(0.97, 0.98, 1),
    borderWidth: 1,
    textColor: rgb(0.08, 0.1, 0.15),
    font,
  };

  label('Applicant name *', 662);
  const name = form.createTextField('applicant.name');
  name.enableRequired();
  name.setText('Ada Lovelace');
  name.addToPage(page, { x: 180, y: 662, width: 330, height: 26, ...control });

  label('Record ID', 620);
  const record = form.createTextField('record.id');
  record.setText('FOLIO-0042');
  record.enableReadOnly();
  record.addToPage(page, { x: 180, y: 620, width: 180, height: 26, ...control });

  label('Notes', 518);
  const notes = form.createTextField('applicant.notes');
  notes.enableMultiline();
  notes.setText('Local review requested.');
  notes.addToPage(page, { x: 180, y: 518, width: 330, height: 78, ...control });

  label('Accept terms', 474);
  const accepted = form.createCheckBox('terms.accepted');
  accepted.addToPage(page, { x: 180, y: 474, width: 20, height: 20, ...control });

  label('Contact method', 426);
  const contact = form.createRadioGroup('contact.method');
  contact.addOptionToPage('Email', page, { x: 180, y: 426, width: 18, height: 18, ...control });
  page.drawText('Email', { x: 204, y: 431, size: 10, font });
  contact.addOptionToPage('Phone', page, { x: 270, y: 426, width: 18, height: 18, ...control });
  page.drawText('Phone', { x: 294, y: 431, size: 10, font });
  contact.select('Email');

  label('State', 378);
  const state = form.createDropdown('address.state');
  state.setOptions(['Illinois', 'Texas', 'Wisconsin']);
  state.select('Illinois');
  state.addToPage(page, { x: 180, y: 378, width: 180, height: 26, ...control });

  label('Interests', 260);
  const interests = form.createOptionList('interests');
  interests.setOptions(['Research', 'Compliance', 'Operations']);
  interests.enableMultiselect();
  interests.select(['Research', 'Compliance']);
  interests.addToPage(page, { x: 180, y: 260, width: 220, height: 92, ...control });

  if (includeButton) {
    label('PDF action', 210);
    const button = form.createButton('actions.submit');
    button.addToPage('Submit action (unsupported)', page, { x: 180, y: 210, width: 190, height: 28, ...control });
    page.drawText('Folio does not execute embedded PDF actions or JavaScript.', {
      x: 56, y: 150, size: 9, font, color: rgb(0.5, 0.34, 0.08),
    });
  } else {
    page.drawText('Flatten-to-copy fixture: all fields use supported appearances.', {
      x: 56, y: 150, size: 9, font, color: rgb(0.12, 0.42, 0.28),
    });
  }
  form.updateFieldAppearances(font);
  fs.writeFileSync(path.join(outDir, filename), await doc.save({ useObjectStreams: false }));
}

await makeSample();
await makeSmall();
await makeDamaged();
await makeScanned();
await makeForms();
await makeForms({ includeButton: false, filename: 'forms-flattenable.pdf' });
console.log('fixtures written to', outDir);
