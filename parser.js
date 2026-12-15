/*
 * Minimal, dependency-free spreadsheet reader.
 * Supports: .xlsx (Open XML), .xls (BIFF8 / Excel 97-2003) and .csv/.txt
 * Usage: const rows = await SheetParser.parse(arrayBuffer);   // -> array of arrays of strings
 */
(function (root) {
  'use strict';

  const utf8 = new TextDecoder('utf-8');

  /* ---------------------------------------------------------- helpers */
  function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
      const l = e.toLowerCase();
      if (l === 'amp') return '&';
      if (l === 'lt') return '<';
      if (l === 'gt') return '>';
      if (l === 'quot') return '"';
      if (l === 'apos') return "'";
      if (l[1] === 'x') return String.fromCodePoint(parseInt(l.slice(2), 16));
      return String.fromCodePoint(parseInt(l.slice(1), 10));
    });
  }

  function attrs(str) {
    const o = {};
    const re = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
    let m;
    while ((m = re.exec(str))) o[m[1]] = decodeEntities(m[2]);
    return o;
  }

  function colToIndex(letters) {
    let n = 0;
    for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  }

  function finish(grid) {
    const rows = [];
    let maxC = 0;
    grid.forEach((r) => { if (r) maxC = Math.max(maxC, r.length); });
    for (let r = 0; r < grid.length; r++) {
      const src = grid[r] || [];
      const row = [];
      for (let c = 0; c < maxC; c++) {
        const v = src[c];
        row.push(v === undefined || v === null ? '' : String(v).trim());
      }
      rows.push(row);
    }
    while (rows.length && rows[rows.length - 1].every((v) => v === '')) rows.pop();
    return rows;
  }

  function setCell(grid, r, c, v) {
    if (!grid[r]) grid[r] = [];
    grid[r][c] = v;
  }

  /* ------------------------------------------------------------- CSV */
  function parseCsv(text) {
    text = text.replace(/^\uFEFF/, '');
    const firstLine = text.split(/\r?\n/, 1)[0] || '';
    const counts = { ',': 0, ';': 0, '\t': 0 };
    for (const ch of firstLine) if (ch in counts) counts[ch]++;
    const delim = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    const grid = [];
    let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
        } else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cur); cur = '';
        grid.push(row); row = [];
      } else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); grid.push(row); }
    return finish(grid);
  }

  /* ------------------------------------------------------------ XLSX */
  async function inflateRaw(u8) {
    const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function openZip(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('This is not a valid .xlsx file.');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = {};
    for (let i = 0; i < count; i++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true);
      const elen = dv.getUint16(p + 30, true);
      const clen = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const name = utf8.decode(u8.subarray(p + 46, p + 46 + nlen));
      files[name] = { method, csize, off };
      p += 46 + nlen + elen + clen;
    }
    return {
      async read(name) {
        const f = files[name];
        if (!f) return null;
        const lnlen = dv.getUint16(f.off + 26, true);
        const lelen = dv.getUint16(f.off + 28, true);
        const start = f.off + 30 + lnlen + lelen;
        const data = u8.subarray(start, start + f.csize);
        if (f.method === 0) return utf8.decode(data);
        if (f.method === 8) return utf8.decode(await inflateRaw(data));
        throw new Error('Unsupported compression in .xlsx file.');
      },
    };
  }

  function textOf(xml) {
    xml = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    let out = '';
    const re = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g;
    let m;
    while ((m = re.exec(xml))) out += m[1] || '';
    return decodeEntities(out);
  }

  async function parseXlsx(buf) {
    const z = openZip(buf);

    const shared = [];
    const ssXml = await z.read('xl/sharedStrings.xml');
    if (ssXml) {
      const re = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g;
      let m;
      while ((m = re.exec(ssXml))) shared.push(textOf(m[1] || ''));
    }

    // locate the first worksheet
    let sheetPath = 'xl/worksheets/sheet1.xml';
    const wbXml = await z.read('xl/workbook.xml');
    const relXml = await z.read('xl/_rels/workbook.xml.rels');
    if (wbXml && relXml) {
      const sm = /<sheet\b[^>]*>/.exec(wbXml);
      if (sm) {
        const rid = attrs(sm[0])['r:id'];
        const re = /<Relationship\b[^>]*>/g;
        let m;
        while ((m = re.exec(relXml))) {
          const a = attrs(m[0]);
          if (a.Id === rid) {
            sheetPath = a.Target.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target.replace(/^\.\//, '');
            break;
          }
        }
      }
    }
    const xml = await z.read(sheetPath);
    if (!xml) throw new Error('Could not find a worksheet in this .xlsx file.');

    const grid = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let m;
    while ((m = cellRe.exec(xml))) {
      const a = attrs(m[1]);
      const ref = /^([A-Z]+)(\d+)$/.exec(a.r || '');
      if (!ref || m[2] === undefined) continue;
      const inner = m[2];
      let val = '';
      const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
      if (a.t === 's') val = shared[parseInt(vm ? vm[1] : '-1', 10)] || '';
      else if (a.t === 'inlineStr') val = textOf(inner);
      else if (a.t === 'b') val = vm && vm[1] === '1' ? 'TRUE' : 'FALSE';
      else if (vm) val = decodeEntities(vm[1]);
      setCell(grid, parseInt(ref[2], 10) - 1, colToIndex(ref[1]), val);
    }
    return finish(grid);
  }

  /* ------------------------------------------------------------- XLS */
  function readOle(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    const ssz = 1 << dv.getUint16(30, true);
    const mssz = 1 << dv.getUint16(32, true);
    const dirStart = dv.getUint32(48, true);
    const cutoff = dv.getUint32(56, true);
    const mfStart = dv.getUint32(60, true);
    const nMF = dv.getUint32(64, true);
    const difStart = dv.getUint32(68, true);
    const nDif = dv.getUint32(72, true);
    const secOff = (s) => (s + 1) * ssz;
    const END = 0xFFFFFFFA;

    const fatSecs = [];
    for (let i = 0; i < 109; i++) {
      const s = dv.getUint32(76 + i * 4, true);
      if (s < END) fatSecs.push(s);
    }
    let ds = difStart;
    for (let i = 0; i < nDif && ds < END; i++) {
      const o = secOff(ds);
      const per = ssz / 4 - 1;
      for (let j = 0; j < per; j++) {
        const s = dv.getUint32(o + j * 4, true);
        if (s < END) fatSecs.push(s);
      }
      ds = dv.getUint32(o + per * 4, true);
    }
    const fat = [];
    for (const s of fatSecs) {
      const o = secOff(s);
      for (let j = 0; j < ssz / 4; j++) fat.push(dv.getUint32(o + j * 4, true));
    }
    function chain(start, table) {
      const out = [], seen = new Set();
      let s = start;
      while (s !== undefined && s < END && !seen.has(s)) { seen.add(s); out.push(s); s = table[s]; }
      return out;
    }
    function readStream(start, size) {
      const secs = chain(start, fat);
      const out = new Uint8Array(secs.length * ssz);
      secs.forEach((s, i) => out.set(u8.subarray(secOff(s), secOff(s) + ssz), i * ssz));
      return size === undefined ? out : out.subarray(0, size);
    }

    const dir = readStream(dirStart);
    const ddv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
    const entries = [];
    for (let o = 0; o + 128 <= dir.length; o += 128) {
      const nlen = ddv.getUint16(o + 64, true);
      let name = '';
      for (let k = 0; k < Math.max(0, nlen - 2); k += 2) name += String.fromCharCode(ddv.getUint16(o + k, true));
      entries.push({ name, type: dir[o + 66], start: ddv.getUint32(o + 116, true), size: ddv.getUint32(o + 120, true) });
    }
    const rootE = entries.find((e) => e.type === 5);
    const wbE = entries.find((e) => e.type === 2 && (e.name === 'Workbook' || e.name === 'Book'));
    if (!wbE) throw new Error('No Excel workbook stream found in this .xls file.');

    if (wbE.size >= cutoff) return readStream(wbE.start, wbE.size);

    const miniStream = readStream(rootE.start, rootE.size);
    const mfBytes = readStream(mfStart, nMF * ssz);
    const mdv = new DataView(mfBytes.buffer, mfBytes.byteOffset, mfBytes.byteLength);
    const miniFat = [];
    for (let i = 0; i + 4 <= mfBytes.length; i += 4) miniFat.push(mdv.getUint32(i, true));
    const secs = chain(wbE.start, miniFat);
    const out = new Uint8Array(secs.length * mssz);
    secs.forEach((s, i) => out.set(miniStream.subarray(s * mssz, s * mssz + mssz), i * mssz));
    return out.subarray(0, wbE.size);
  }

  function readSST(chunks) {
    let ci = 0, pos = 0;
    const out = [];
    const cur = () => chunks[ci];
    const adv = () => { ci++; pos = 0; };
    const u8 = () => { while (pos >= cur().length) adv(); return cur()[pos++]; };
    const u16 = () => u8() | (u8() << 8);
    const u32 = () => (u16() | (u16() << 16)) >>> 0;
    const skip = (n) => {
      while (n > 0) {
        if (pos >= cur().length) { adv(); continue; }
        const t = Math.min(n, cur().length - pos);
        pos += t; n -= t;
      }
    };
    try {
      u32();
      const unique = u32();
      for (let i = 0; i < unique; i++) {
        const cch = u16();
        const fl = u8();
        let hi = fl & 1;
        let runs = 0, extLen = 0;
        if (fl & 8) runs = u16();
        if (fl & 4) extLen = u32();
        let s = '';
        let remaining = cch;
        while (remaining > 0) {
          if (pos >= cur().length) { adv(); hi = cur()[pos++] & 1; continue; }
          const avail = cur().length - pos;
          const per = hi ? 2 : 1;
          const n = Math.min(remaining, Math.floor(avail / per));
          if (n === 0) { pos = cur().length; continue; }
          const c = cur();
          for (let j = 0; j < n; j++) {
            if (hi) { s += String.fromCharCode(c[pos] | (c[pos + 1] << 8)); pos += 2; }
            else s += String.fromCharCode(c[pos++]);
          }
          remaining -= n;
        }
        skip(runs * 4 + extLen);
        out.push(s);
      }
    } catch (e) { /* truncated table: return what we have */ }
    return out;
  }

  function readUStr(d, off) {
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const cch = dv.getUint16(off, true);
    const fl = d[off + 2];
    let p = off + 3;
    if (fl & 8) p += 2;
    if (fl & 4) p += 4;
    let s = '';
    if (fl & 1) { for (let i = 0; i < cch; i++) { s += String.fromCharCode(dv.getUint16(p, true)); p += 2; } }
    else { for (let i = 0; i < cch; i++) s += String.fromCharCode(d[p++]); }
    return s;
  }

  function rkToNumber(rk) {
    let v;
    if (rk & 2) v = rk >> 2;
    else {
      const b = new DataView(new ArrayBuffer(8));
      b.setUint32(4, (rk & 0xFFFFFFFC) >>> 0, true);
      v = b.getFloat64(0, true);
    }
    return rk & 1 ? v / 100 : v;
  }

  function parseXls(buf) {
    const wb = readOle(buf);
    const dv = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);

    // --- workbook globals
    let p = 0, inSST = false, sheetOffset = null;
    const sstChunks = [];
    while (p + 4 <= wb.length) {
      const id = dv.getUint16(p, true), len = dv.getUint16(p + 2, true);
      const d = wb.subarray(p + 4, p + 4 + len);
      if (id === 0x00FC) { sstChunks.push(d); inSST = true; }
      else if (id === 0x003C && inSST) sstChunks.push(d);
      else inSST = false;
      if (id === 0x0085 && sheetOffset === null && d[5] === 0) sheetOffset = dv.getUint32(p + 4, true);
      if (id === 0x000A) break;
      p += 4 + len;
    }
    if (sheetOffset === null) throw new Error('No worksheet found in this .xls file.');
    const sst = sstChunks.length ? readSST(sstChunks) : [];

    // --- first worksheet
    const grid = [];
    let pendingFormula = null;
    p = sheetOffset;
    let started = false;
    while (p + 4 <= wb.length) {
      const id = dv.getUint16(p, true), len = dv.getUint16(p + 2, true);
      const o = p + 4;
      const d = wb.subarray(o, o + len);
      if (id === 0x0809) { if (started) { /* nested substream */ } started = true; }
      else if (id === 0x000A) break;
      else if (id === 0x00FD) setCell(grid, dv.getUint16(o, true), dv.getUint16(o + 2, true), sst[dv.getUint32(o + 6, true)] || '');
      else if (id === 0x0204 || id === 0x00D6) setCell(grid, dv.getUint16(o, true), dv.getUint16(o + 2, true), readUStr(d, 6));
      else if (id === 0x0203) setCell(grid, dv.getUint16(o, true), dv.getUint16(o + 2, true), dv.getFloat64(o + 6, true));
      else if (id === 0x027E) setCell(grid, dv.getUint16(o, true), dv.getUint16(o + 2, true), rkToNumber(dv.getUint32(o + 6, true)));
      else if (id === 0x00BD) {
        const r = dv.getUint16(o, true), c0 = dv.getUint16(o + 2, true);
        const c1 = dv.getUint16(o + len - 2, true);
        for (let c = c0, q = o + 4; c <= c1; c++, q += 6) setCell(grid, r, c, rkToNumber(dv.getUint32(q + 2, true)));
      } else if (id === 0x0006) {
        const r = dv.getUint16(o, true), c = dv.getUint16(o + 2, true);
        if (d[6] === 0 && d[12] === 0xFF && d[13] === 0xFF) pendingFormula = [r, c];
        else if (!(d[12] === 0xFF && d[13] === 0xFF)) setCell(grid, r, c, dv.getFloat64(o + 6, true));
      } else if (id === 0x0207 && pendingFormula) {
        setCell(grid, pendingFormula[0], pendingFormula[1], readUStr(d, 0));
        pendingFormula = null;
      }
      p += 4 + len;
    }
    return finish(grid);
  }

  /* ------------------------------------------------------------ main */
  async function parse(buf) {
    const u8 = new Uint8Array(buf);
    if (u8[0] === 0x50 && u8[1] === 0x4B) return parseXlsx(buf);                       // "PK" -> xlsx
    if (u8[0] === 0xD0 && u8[1] === 0xCF && u8[2] === 0x11 && u8[3] === 0xE0) return parseXls(buf); // OLE2 -> xls
    return parseCsv(utf8.decode(u8));
  }

  const api = { parse, parseXlsx, parseXls, parseCsv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SheetParser = api;
})(typeof self !== 'undefined' ? self : this);
