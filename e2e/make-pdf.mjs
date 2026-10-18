// Sample PDF for the suite: 4 pages, outline "7 Linear classifiers" > "7.1 Convex sets", "7.2 SVM" (same shape as helper/test/docs.test.ts).
import { PDFDocument, PDFName, PDFString } from "pdf-lib";

export async function samplePdf() {
  const doc = await PDFDocument.create();
  const text = (page, lines) => lines.forEach(([t, y, size]) => page.drawText(t, { x: 50, y, size }));
  const p1 = doc.addPage([800, 600]); text(p1, [["Introduction to machine learning and pattern classification.", 550, 12]]);
  const p2 = doc.addPage([800, 600]); text(p2, [["7 Linear classifiers", 550, 14], ["Linear models for classification separate classes with hyperplanes.", 500, 12]]);
  const p3 = doc.addPage([800, 600]); text(p3, [["7.1 Convex sets", 550, 14], ["A convex set contains the line segment connecting any two points in the set.", 500, 12]]);
  const p4 = doc.addPage([800, 600]); text(p4, [["7.2 SVM", 550, 14], ["Support vector machines find the maximum margin separating hyperplane.", 500, 12]]);
  const c = doc.context;
  const [root, i7, i71, i72] = [c.nextRef(), c.nextRef(), c.nextRef(), c.nextRef()];
  const dest = page => c.obj([page.ref, PDFName.of("Fit")]);
  c.assign(i7, c.obj({ Title: PDFString.of("7 Linear classifiers"), Parent: root, Dest: dest(p2), First: i71, Last: i72, Count: 2 }));
  c.assign(i71, c.obj({ Title: PDFString.of("7.1 Convex sets"), Parent: i7, Dest: dest(p3), Next: i72 }));
  c.assign(i72, c.obj({ Title: PDFString.of("7.2 SVM"), Parent: i7, Dest: dest(p4), Prev: i71 }));
  c.assign(root, c.obj({ Type: PDFName.of("Outlines"), First: i7, Last: i7, Count: 3 }));
  doc.catalog.set(PDFName.of("Outlines"), root);
  return Buffer.from(await doc.save());
}
