const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const {
  decodeText,
  extractWordXmlText,
  readDocumentBuffer
} = require("../src/document-reader");

test("decodeText falls back to GB18030 for common Chinese text files", () => {
  const decoded = decodeText(Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]));

  assert.equal(decoded.text, "中文");
  assert.equal(decoded.encoding, "gb18030");
});

test("decodeText respects UTF-16LE BOM", () => {
  const bytes = Uint8Array.from([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65]);
  const decoded = decodeText(bytes);

  assert.equal(decoded.text, "中文");
  assert.equal(decoded.encoding, "utf-16le");
});

test("extractWordXmlText reads docx paragraphs, tabs, line breaks, and XML entities", () => {
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    "<w:body>",
    "<w:p><w:r><w:t>标题</w:t></w:r></w:p>",
    "<w:p><w:r><w:t>Tom &amp; Jerry</w:t><w:tab/><w:t>&lt;ok&gt;</w:t></w:r></w:p>",
    "<w:p><w:r><w:t>换行</w:t><w:br/><w:t>二行</w:t></w:r></w:p>",
    "</w:body>",
    "</w:document>"
  ].join("");

  assert.equal(extractWordXmlText(xml), "标题\nTom & Jerry\t<ok>\n换行\n二行");
});

test("readDocumentBuffer extracts text from a deflated docx file", async () => {
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    "<w:body>",
    "<w:p><w:r><w:t>第一段</w:t></w:r></w:p>",
    "<w:p><w:r><w:t>第二段</w:t></w:r></w:p>",
    "</w:body>",
    "</w:document>"
  ].join("");
  const docx = createZip([
    {
      name: "[Content_Types].xml",
      content: "<Types></Types>",
      method: 0
    },
    {
      name: "word/document.xml",
      content: xml,
      method: 8
    }
  ]);
  const result = await readDocumentBuffer(docx, {
    fileName: "sample.docx"
  });

  assert.equal(result.format, "docx");
  assert.equal(result.encoding, "OOXML");
  assert.equal(result.text, "第一段\n第二段");
});

test("readDocumentBuffer rejects legacy binary doc files", async () => {
  await assert.rejects(
    readDocumentBuffer(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), {
      fileName: "old.doc"
    }),
    /暂不支持旧版 \.doc/
  );
});

function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  entries.forEach((entry) => {
    const name = Buffer.from(entry.name, "utf8");
    const source = Buffer.from(entry.content, "utf8");
    const compressed = entry.method === 8 ? zlib.deflateRawSync(source) : source;
    const localHeader = Buffer.alloc(30);
    const centralHeader = Buffer.alloc(46);

    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(entry.method, 8);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(source.length, 22);
    localHeader.writeUInt16LE(name.length, 26);

    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(entry.method, 10);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(source.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, name, compressed);
    centralParts.push(centralHeader, name);
    offset += localHeader.length + name.length + compressed.length;
  });

  const centralDirectoryOffset = offset;
  const centralDirectory = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(centralDirectoryOffset, 16);

  return Buffer.concat([...localParts, centralDirectory, endRecord]);
}
