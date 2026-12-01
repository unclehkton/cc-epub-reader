import JSZip from "jszip";
import { readArchiveEntryText, utf8ByteLength } from "../reader/archive-text";
import { resolvePackagePath } from "../reader/package-path";
import {
  MAX_ENTRY_UNCOMPRESSED_BYTES,
  MAX_METADATA_ENTRY_BYTES,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
} from "./epub-validator";

const OMITTED_ELEMENTS = new Set(
  "audio canvas embed form head iframe img math noscript object script style svg template title video".split(" "),
);
const BLOCK_ELEMENTS = new Set(
  "address article aside dd details div dl dt figcaption figure footer header main nav p pre section summary table tr".split(" "),
);
const TEXT_MEDIA_TYPES = new Set(["application/xhtml+xml", "text/html"]);

function trimMarkdown(text: string): string {
  return text.replace(/ +\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function renderChildren(node: Node): string {
  return Array.from(node.childNodes, renderNode).join("");
}

function renderNode(node: Node): string {
  if (
    node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE
  ) {
    // Escape inline Markdown and block markers at the start of a text node.
    return (node.nodeValue ?? "")
      .replace(/[\t\n\f\r ]+/g, " ")
      .replace(/[\\`*_\[\]<>~]/g, "\\$&")
      .replace(/^( *)([#+-]|\d+[.)])(?= |$)/, (_, space, marker) =>
        `${space}${marker.slice(0, -1)}\\${marker.slice(-1)}`,
      );
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";

  const element = node as Element;
  const tag = element.localName.toLowerCase();
  if (element.hasAttribute("hidden") || OMITTED_ELEMENTS.has(tag)) return "";
  if (tag === "br") return "\\\n";

  if (tag === "ol" || tag === "ul") {
    const start = Number(element.getAttribute("start") ?? "1");
    const firstNumber = Number.isSafeInteger(start) ? start : 1;
    const rows = Array.from(element.children)
      .filter((child) => child.localName === "li" && !child.hasAttribute("hidden"))
      .map(renderChildren)
      .map(trimMarkdown)
      .filter(Boolean)
      .map((text, index) => {
        const marker = tag === "ol" ? `${firstNumber + index}. ` : "- ";
        return marker + text.replace(/\n(?=.)/g, `\n${" ".repeat(marker.length)}`);
      });
    return rows.length ? `\n\n${rows.join("\n")}\n\n` : "";
  }

  const content = renderChildren(element);
  if (/^h[1-6]$/.test(tag)) {
    const heading = trimMarkdown(content).replace(/\\?\n+/g, " ");
    return heading ? `\n\n${"#".repeat(Number(tag[1]))} ${heading}\n\n` : "";
  }
  if (tag === "td" || tag === "th") return `${content.trim()} `;
  if (tag === "blockquote") {
    const quote = trimMarkdown(content);
    return quote ? `\n\n${quote.replace(/^/gm, "> ")}\n\n` : "";
  }
  return BLOCK_ELEMENTS.has(tag) ? `\n\n${content.trim()}\n\n` : content;
}

function chapterToMarkdown(parser: DOMParser, source: string): string {
  const xml = parser.parseFromString(source, "application/xml");
  const body = xml.getElementsByTagNameNS("*", "body")[0];
  if (body && !xml.getElementsByTagNameNS("*", "parsererror").length) {
    return trimMarkdown(renderChildren(body));
  }
  // HTML exports and XHTML with HTML named entities may need HTML parsing.
  // Template content stays inert while we extract its text.
  const template = document.createElement("template");
  template.innerHTML = source;
  return trimMarkdown(renderChildren(template.content));
}

async function readText(zip: JSZip, path: string, maxBytes: number): Promise<string> {
  const entry = zip.file(path);
  const text = entry ? await readArchiveEntryText(entry, { maxBytes }) : null;
  if (text === null) throw new Error("Unable to read EPUB text entry");
  return text;
}

function findTextItem(manifest: Map<string, Element>, id: string): Element | undefined {
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const item = manifest.get(id);
    if (!item) throw new Error("Missing EPUB manifest item");
    if (TEXT_MEDIA_TYPES.has(item.getAttribute("media-type") ?? "")) return item;
    id = item.getAttribute("fallback") ?? "";
  }
  return undefined;
}

/** Export readable spine content to a UTF-8 Markdown file. */
export async function exportEpubMarkdown(bytes: ArrayBuffer): Promise<Blob | null> {
  const zip = await JSZip.loadAsync(bytes);
  const parser = new DOMParser();
  const container = await readText(zip, "META-INF/container.xml", MAX_METADATA_ENTRY_BYTES);
  const packagePath = parser.parseFromString(container, "application/xml")
    .getElementsByTagNameNS("*", "rootfile")[0]?.getAttribute("full-path");
  if (!packagePath) throw new Error("Missing EPUB package path");

  const packageXml = await readText(zip, packagePath, MAX_METADATA_ENTRY_BYTES);
  const epubPackage = parser.parseFromString(packageXml, "application/xml");
  const manifest = epubPackage.getElementsByTagNameNS("*", "manifest")[0];
  const spine = epubPackage.getElementsByTagNameNS("*", "spine")[0];
  if (!manifest || !spine) throw new Error("Missing EPUB manifest or spine");

  const items = new Map<string, Element>();
  for (const item of manifest.getElementsByTagNameNS("*", "item")) {
    const id = item.getAttribute("id");
    if (id) items.set(id, item);
  }

  const chapters: string[] = [];
  let outputBytes = 0;
  for (const reference of spine.getElementsByTagNameNS("*", "itemref")) {
    const item = findTextItem(items, reference.getAttribute("idref") ?? "");
    if (!item) continue;
    const path = resolvePackagePath(packagePath, item.getAttribute("href") ?? "");
    if (!path) throw new Error("Invalid EPUB chapter path");
    const source = await readText(zip, path, MAX_ENTRY_UNCOMPRESSED_BYTES);
    const chapter = chapterToMarkdown(parser, source);
    if (!chapter) continue;
    outputBytes += utf8ByteLength(chapter) + 2;
    if (outputBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error("EPUB text exceeds the export size limit");
    }
    if (chapters.length) chapters.push("\n\n");
    chapters.push(chapter);
  }

  if (!chapters.length) return null;
  return new Blob([...chapters, "\n"], { type: "text/markdown;charset=utf-8" });
}
