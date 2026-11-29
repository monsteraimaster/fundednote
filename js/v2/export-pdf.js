// Minimal PDF writer using the built-in Helvetica fonts (Latin text only).
const W = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
export function toLatin(s) {
  return String(s ?? "").replace(/\u20B9/g, "Rs ").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, "-").replace(/\u2026/g, "...").replace(/\u2022/g, "-").replace(/\u00A0/g, " ").replace(/[^\x20-\x7E\n]/g, "?");
}
export const textWidth = (s, size, bold) => { let w = 0; for (const ch of s) w += W[ch.charCodeAt(0) - 32] ?? 556; return (w / 1000) * size * (bold ? 1.07 : 1); };
export function wrap(text, size, maxWidth, bold = false) {
  const lines = [];
  for (const raw of toLatin(text).split("\n")) {
    let line = "";
    for (let word of raw.split(/\s+/).filter(Boolean)) {
      while (textWidth(word, size, bold) > maxWidth) { let i = word.length; while (i > 1 && textWidth(word.slice(0, i), size, bold) > maxWidth) i--; if (line) { lines.push(line); line = ""; } lines.push(word.slice(0, i)); word = word.slice(i); }
      const next = line ? line + " " + word : word;
      if (textWidth(next, size, bold) > maxWidth) { lines.push(line); line = word; } else line = next;
    }
    lines.push(line);
  }
  return lines;
}
const pdfStr = (s) => "(" + s.replace(/[\\()]/g, "\\$&") + ")";
export function buildPdf(doc) {
  const land = !!doc.landscape, PW = land ? 841.89 : 595.28, PH = land ? 595.28 : 841.89, M = land ? 64 : 56, maxW = PW - 2 * M;
  const pages = []; let ops = [], y = PH - M;
  const newPage = () => { if (ops.length) pages.push(ops); ops = []; y = PH - M; };
  const write = (text, { size = 11, bold = false, gap = 6, indent = 0, color = "0.12 0.16 0.22" } = {}) => {
    for (const line of wrap(text, size, maxW - indent, bold)) {
      if (y - size < M) newPage();
      y -= size * 1.35;
      if (line) ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${color} rg ${(M + indent).toFixed(2)} ${y.toFixed(2)} Td ${pdfStr(line)} Tj ET`);
    }
    y -= gap;
  };
  const navy = "0.04 0.12 0.23", muted = "0.36 0.42 0.50";
  if (land) {
    y = PH / 2 + 60; write(doc.title, { size: 30, bold: true, color: navy }); if (doc.subtitle) write(doc.subtitle, { size: 13, color: muted });
    for (const s of doc.sections || []) { newPage(); y -= 20; write(s.heading, { size: 26, bold: true, gap: 22, color: navy }); for (const p of s.paragraphs || []) write(p, { size: 15, gap: 12 }); for (const b of s.bullets || []) write("- " + b, { size: 15, gap: 12, indent: 8 }); }
  } else {
    write(doc.title, { size: 22, bold: true, gap: 4, color: navy }); if (doc.subtitle) write(doc.subtitle, { size: 10, gap: 18, color: muted });
    for (const s of doc.sections || []) { if (y < M + 60) newPage(); y -= 6; if (s.heading) write(s.heading, { size: 14, bold: true, gap: 4, color: navy }); for (const p of s.paragraphs || []) write(p); for (const b of s.bullets || []) write("- " + b, { indent: 10, gap: 4 }); }
  }
  if (ops.length || !pages.length) pages.push(ops);

  const objs = []; const add = (body) => { objs.push(body); return objs.length; };
  add("<< /Type /Catalog /Pages 2 0 R >>"); add("");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const kids = [];
  for (const p of pages) { const stream = p.join("\n"); const c = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`); kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${c} 0 R >>`)); }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => k + " 0 R").join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n"; const offsets = [];
  objs.forEach((b, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${b}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("") + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length); for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 255;
  return { bytes, pageCount: pages.length };
}
