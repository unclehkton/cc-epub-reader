import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { exportEpubMarkdown } from "../../src/library/epub-markdown";
import { makeEpub } from "../helpers/make-epub";

describe("EPUB Markdown export", () => {
  it("reads encoded chapter paths in spine order and keeps basic text structure", async () => {
    const epub = await makeEpub({
      rootfilePath: "Publication/Packages/content.opf",
      chapters: [
        {
          id: "a",
          href: "../Text/One%20Chapter.xhtml",
          title: "Unused head title",
          body: "<h2>First chapter</h2><p>First line<br/>Second line</p>",
        },
        {
          id: "b",
          href: "b.xhtml",
          title: "Another unused title",
          body: "<h1>Second chapter</h1><p>Readable&nbsp;text.</p>"
            + '<img src="https://example.test/cover.png" alt="Omitted alt"/>'
            + '<ol start="3"><li>Item <a href="https://example.test">with link text</a></li>'
            + '<li>Next item</li></ol><p hidden="hidden">Hidden text</p>',
        },
      ],
    });
    const zip = await JSZip.loadAsync(await epub.arrayBuffer());
    const encoded = "Publication/Text/One%20Chapter.xhtml";
    zip.file("Publication/Text/One Chapter.xhtml", await zip.file(encoded)!.async("string"));
    zip.remove(encoded);
    const path = "Publication/Packages/content.opf";
    const opf = await zip.file(path)!.async("string");
    zip.file(path, opf.replace(
      /(<itemref idref="a"\/>)(\s+)(<itemref idref="b"\/>)/,
      "$3$2$1",
    ));

    const markdown = await exportEpubMarkdown(await zip.generateAsync({ type: "arraybuffer" }));
    expect(markdown?.type).toBe("text/markdown;charset=utf-8");
    expect(await markdown?.text()).toBe(
      "# Second chapter\n\nReadable\u00a0text.\n\n3. Item with link text\n4. Next item\n\n"
      + "## First chapter\n\nFirst line\\\nSecond line\n",
    );
  });

  it("returns no file for a book with image-only pages", async () => {
    const epub = await makeEpub({
      chapters: [{
        id: "cover",
        href: "cover.xhtml",
        title: "Cover",
        body: '<img src="cover.png" alt="Cover"/><svg><text>Inside image</text></svg>',
      }],
    });
    expect(await exportEpubMarkdown(await epub.arrayBuffer())).toBeNull();
  });
});
