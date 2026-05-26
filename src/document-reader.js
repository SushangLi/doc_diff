(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.DocumentReader = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  async function readDocumentFile(file) {
    const buffer = await file.arrayBuffer();
    return readDocumentBuffer(buffer, {
      fileName: file.name || "",
      mimeType: file.type || ""
    });
  }

  async function readDocumentBuffer(buffer, options) {
    const settings = Object.assign({
      fileName: "",
      mimeType: ""
    }, options);
    const bytes = toUint8Array(buffer);

    if (isLegacyDocFile(bytes, settings.fileName)) {
      throw new Error("暂不支持旧版 .doc，请另存为 .docx 后再比较");
    }

    if (isDocxFile(bytes, settings.fileName, settings.mimeType)) {
      return {
        text: await extractDocxText(bytes, settings),
        format: "docx",
        encoding: "OOXML"
      };
    }

    const decoded = decodeText(bytes);
    return {
      text: decoded.text,
      format: "text",
      encoding: decoded.encoding
    };
  }

  function toUint8Array(buffer) {
    if (buffer instanceof Uint8Array) {
      return buffer;
    }

    return new Uint8Array(buffer);
  }

  function isDocxFile(bytes, fileName, mimeType) {
    const normalizedName = String(fileName || "").toLowerCase();
    return normalizedName.endsWith(".docx") || mimeType === DOCX_MIME;
  }

  function isLegacyDocFile(bytes, fileName) {
    const normalizedName = String(fileName || "").toLowerCase();
    const hasCompoundSignature =
      bytes.length >= 8 &&
      bytes[0] === 0xd0 &&
      bytes[1] === 0xcf &&
      bytes[2] === 0x11 &&
      bytes[3] === 0xe0 &&
      bytes[4] === 0xa1 &&
      bytes[5] === 0xb1 &&
      bytes[6] === 0x1a &&
      bytes[7] === 0xe1;

    return normalizedName.endsWith(".doc") || hasCompoundSignature;
  }

  function decodeText(bytes, preferredEncoding) {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      return decodeWithEncoding(bytes.slice(3), "utf-8", false);
    }

    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      return decodeWithEncoding(bytes.slice(2), "utf-16le", false);
    }

    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return decodeWithEncoding(bytes.slice(2), "utf-16be", false);
    }

    const utf16Guess = guessUtf16Encoding(bytes);
    if (utf16Guess) {
      return decodeWithEncoding(bytes, utf16Guess, false);
    }

    const candidates = [];
    if (preferredEncoding) {
      candidates.push(preferredEncoding);
    }
    candidates.push("utf-8");

    for (const encoding of candidates) {
      const decoded = tryDecode(bytes, encoding, true);
      if (decoded) {
        return decoded;
      }
    }

    for (const encoding of ["gb18030", "gbk", "big5"]) {
      const decoded = tryDecode(bytes, encoding, false);
      if (decoded) {
        return decoded;
      }
    }

    return decodeWithEncoding(bytes, "utf-8", false);
  }

  function guessUtf16Encoding(bytes) {
    if (bytes.length < 4) {
      return null;
    }

    let evenNulls = 0;
    let oddNulls = 0;
    const sampleLength = Math.min(bytes.length, 200);

    for (let index = 0; index < sampleLength; index += 1) {
      if (bytes[index] !== 0) {
        continue;
      }

      if (index % 2 === 0) {
        evenNulls += 1;
      } else {
        oddNulls += 1;
      }
    }

    if (oddNulls > sampleLength * 0.2 && evenNulls === 0) {
      return "utf-16le";
    }

    if (evenNulls > sampleLength * 0.2 && oddNulls === 0) {
      return "utf-16be";
    }

    return null;
  }

  function tryDecode(bytes, encoding, fatal) {
    try {
      return decodeWithEncoding(bytes, encoding, fatal);
    } catch (error) {
      return null;
    }
  }

  function decodeWithEncoding(bytes, encoding, fatal) {
    const decoder = new TextDecoder(encoding, {
      fatal
    });

    return {
      text: decoder.decode(bytes),
      encoding
    };
  }

  async function extractDocxText(bytes, options) {
    const entries = await readZipEntries(bytes, options);
    const documentXml = entries.get("word/document.xml");

    if (!documentXml) {
      throw new Error("不是有效的 docx 文件：缺少 word/document.xml");
    }

    const decodedXml = decodeText(documentXml, "utf-8").text;
    const text = extractWordXmlText(decodedXml);

    if (text.trim() === "") {
      return "";
    }

    return text;
  }

  async function readZipEntries(bytes, options) {
    const endRecordOffset = findEndOfCentralDirectory(bytes);
    if (endRecordOffset < 0) {
      throw new Error("不是有效的 docx 文件：无法读取 ZIP 目录");
    }

    const entryCount = readUInt16(bytes, endRecordOffset + 10);
    const centralDirectoryOffset = readUInt32(bytes, endRecordOffset + 16);
    const entries = new Map();
    let offset = centralDirectoryOffset;

    for (let index = 0; index < entryCount; index += 1) {
      if (readUInt32(bytes, offset) !== 0x02014b50) {
        throw new Error("不是有效的 docx 文件：ZIP 目录损坏");
      }

      const flags = readUInt16(bytes, offset + 8);
      const method = readUInt16(bytes, offset + 10);
      const compressedSize = readUInt32(bytes, offset + 20);
      const fileNameLength = readUInt16(bytes, offset + 28);
      const extraLength = readUInt16(bytes, offset + 30);
      const commentLength = readUInt16(bytes, offset + 32);
      const localHeaderOffset = readUInt32(bytes, offset + 42);
      const nameBytes = bytes.slice(offset + 46, offset + 46 + fileNameLength);
      const name = decodeZipName(nameBytes, flags);

      if (!name.endsWith("/")) {
        entries.set(name, await inflateZipEntry(bytes, localHeaderOffset, compressedSize, method, options));
      }

      offset += 46 + fileNameLength + extraLength + commentLength;
    }

    return entries;
  }

  function findEndOfCentralDirectory(bytes) {
    const minOffset = Math.max(0, bytes.length - 0xffff - 22);

    for (let offset = bytes.length - 22; offset >= minOffset; offset -= 1) {
      if (readUInt32(bytes, offset) === 0x06054b50) {
        return offset;
      }
    }

    return -1;
  }

  async function inflateZipEntry(bytes, localHeaderOffset, compressedSize, method, options) {
    if (readUInt32(bytes, localHeaderOffset) !== 0x04034b50) {
      throw new Error("不是有效的 docx 文件：ZIP 本地头损坏");
    }

    const fileNameLength = readUInt16(bytes, localHeaderOffset + 26);
    const extraLength = readUInt16(bytes, localHeaderOffset + 28);
    const dataOffset = localHeaderOffset + 30 + fileNameLength + extraLength;
    const compressedBytes = bytes.slice(dataOffset, dataOffset + compressedSize);

    if (method === 0) {
      return compressedBytes;
    }

    if (method === 8) {
      return inflateRaw(compressedBytes, options);
    }

    throw new Error("不支持的 docx ZIP 压缩方式：" + method);
  }

  async function inflateRaw(bytes, options) {
    if (options && typeof options.inflateRaw === "function") {
      return toUint8Array(await options.inflateRaw(bytes));
    }

    const nodeInflated = inflateRawWithNode(bytes);
    if (nodeInflated) {
      return nodeInflated;
    }

    if (typeof DecompressionStream === "function" && typeof Blob === "function" && typeof Response === "function") {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }

    throw new Error("当前浏览器不支持解压 docx，请使用新版 Chrome、Edge、Firefox 或 Safari");
  }

  function inflateRawWithNode(bytes) {
    if (typeof require !== "function") {
      return null;
    }

    try {
      const zlib = require("node:zlib");
      return new Uint8Array(zlib.inflateRawSync(Buffer.from(bytes)));
    } catch (error) {
      return null;
    }
  }

  function decodeZipName(nameBytes, flags) {
    const encoding = flags & 0x0800 ? "utf-8" : "utf-8";
    return decodeWithEncoding(nameBytes, encoding, false).text;
  }

  function extractWordXmlText(xml) {
    const normalized = String(xml || "")
      .replace(/<w:tbl\b/g, "\n<w:tbl")
      .replace(/<\/w:tbl>/g, "</w:tbl>\n");
    const paragraphMatches = normalized.match(/<(?:[A-Za-z_][\w.-]*:)?p\b[\s\S]*?<\/(?:[A-Za-z_][\w.-]*:)?p>/g) || [];
    const paragraphs = paragraphMatches.map(extractParagraphText);

    if (paragraphs.length > 0) {
      return paragraphs.join("\n");
    }

    return extractParagraphText(normalized);
  }

  function extractParagraphText(xml) {
    const pieces = [];
    const tokenPattern = /<(?:[A-Za-z_][\w.-]*:)?(t|tab|br|cr)\b[^>]*(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?\1>)/g;
    let match;

    while ((match = tokenPattern.exec(xml)) !== null) {
      const tag = match[1];

      if (tag === "t") {
        pieces.push(decodeXmlEntities(match[2] || ""));
      } else if (tag === "tab") {
        pieces.push("\t");
      } else {
        pieces.push("\n");
      }
    }

    return pieces.join("");
  }

  function decodeXmlEntities(value) {
    return String(value)
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"")
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/&#(\d+);/g, (match, codePoint) => String.fromCodePoint(Number(codePoint)))
      .replace(/&#x([0-9a-fA-F]+);/g, (match, codePoint) => String.fromCodePoint(Number.parseInt(codePoint, 16)));
  }

  function readUInt16(bytes, offset) {
    return bytes[offset] | (bytes[offset + 1] << 8);
  }

  function readUInt32(bytes, offset) {
    return (
      (bytes[offset]) |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)
    ) >>> 0;
  }

  return {
    decodeText,
    extractWordXmlText,
    readDocumentBuffer,
    readDocumentFile
  };
});
