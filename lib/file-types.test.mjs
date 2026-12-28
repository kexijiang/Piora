import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./file-types.ts");
}

test("detects image, audio, and document preview paths", async () => {
  const {
    getAudioMime,
    getDocumentMime,
    getImageMime,
    isAudioPath,
    isDocumentPreviewPath,
    isImagePath,
  } = await loadSubject();

  assert.equal(getImageMime("/tmp/screenshot.PNG"), "image/png");
  assert.equal(getAudioMime("C:\\Users\\me\\voice.OPUS"), "audio/ogg");
  assert.equal(getDocumentMime("/tmp/report.docx"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(getDocumentMime("/tmp/deck.pptx"), "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  assert.equal(getDocumentMime("/tmp/legacy.ppt"), "application/vnd.ms-powerpoint");
  assert.equal(isImagePath("/tmp/screenshot.PNG"), true);
  assert.equal(isAudioPath("C:\\Users\\me\\voice.OPUS"), true);
  assert.equal(isDocumentPreviewPath("/tmp/report.pdf"), true);
  assert.equal(isDocumentPreviewPath("/tmp/deck.PPTX"), true);
  assert.equal(isDocumentPreviewPath("/tmp/legacy.PPT"), true);
  assert.equal(isDocumentPreviewPath("/tmp/report.txt"), false);
});

test("extracts extensions from mixed path styles", async () => {
  const { documentPreviewKind, getFileExt } = await loadSubject();

  assert.equal(getFileExt("/tmp/archive.tar.gz"), "gz");
  assert.equal(getFileExt("C:\\Users\\me\\photo.AVIF"), "avif");
  assert.equal(documentPreviewKind("/tmp/manual.PDF"), "pdf");
  assert.equal(documentPreviewKind("/tmp/deck.PPTX"), "pptx");
  assert.equal(documentPreviewKind("/tmp/legacy.ppt"), "ppt");
  assert.equal(documentPreviewKind("/tmp/manual.md"), null);
});

test("routes supported text files to the text viewer and binary previews to read-only viewers", async () => {
  const { canOpenWithSystemDefaultApp, getFileViewerKind, isExecutableFilePath } = await loadSubject();

  assert.equal(getFileViewerKind("/tmp/README.md"), "text");
  assert.equal(getFileViewerKind("C:\\repo\\src\\app.tsx"), "text");
  assert.equal(getFileViewerKind("/tmp/logo.svg"), "image");
  assert.equal(getFileViewerKind("/tmp/voice.mp3"), "audio");
  assert.equal(getFileViewerKind("/tmp/report.pdf"), "document");
  assert.equal(getFileViewerKind("/tmp/report.docx"), "document");
  assert.equal(getFileViewerKind("C:\\workspace\\slides.PPTX"), "document");
  assert.equal(getFileViewerKind("C:\\workspace\\legacy.ppt"), "document");
  assert.equal(getFileViewerKind("/tmp/report.XLSX"), "document");
  for (const ext of ["mp4", "WEBM"]) assert.equal(getFileViewerKind("/tmp/demo." + ext), "video");
  for (const file of ['other.xls', 'macros.xlsm', 'book.xlsb', 'movie.mov', 'film.mkv', 'archive.rar', 'archive.7z', 'legacy.doc', 'archive.zip', 'program.exe']) {
    assert.equal(getFileViewerKind(`C:\\workspace\\${file}`), 'unsupported');
  }
  for (const safe of ['report.xlsx', 'legacy.doc', 'archive.zip', 'slides.key', 'unknown.data']) {
    assert.equal(isExecutableFilePath(`C:\\workspace\\${safe}`), false);
    assert.equal(canOpenWithSystemDefaultApp(`C:\\workspace\\${safe}`), true);
  }
  for (const execFile of ['program.exe', 'setup.msi', 'native.dll', 'script.bat', 'run.cmd', 'payload.bin']) {
    assert.equal(isExecutableFilePath(`C:\\workspace\\${execFile}`), true);
    assert.equal(canOpenWithSystemDefaultApp(`C:\\workspace\\${execFile}`), false);
    assert.equal(getFileViewerKind(`C:\\workspace\\${execFile}`), "unsupported");
  }
  for (const script of ['script.js', 'run.ps1', 'build.sh']) {
    assert.equal(getFileViewerKind(`C:/workspace/${script}`), "text");
    assert.equal(canOpenWithSystemDefaultApp(`C:/workspace/${script}`), false);
  }
  assert.equal(canOpenWithSystemDefaultApp("C:/workspace/Installer.MSIX"), false);
  assert.equal(canOpenWithSystemDefaultApp("C:/workspace/Program.EXE. "), false);
});

test("recognizes Markdown preview paths without changing other text file defaults", async () => {
  const { isHtmlPath, isMarkdownPath } = await loadSubject();
  assert.equal(isMarkdownPath("/tmp/README.md"), true);
  assert.equal(isMarkdownPath("C:\\repo\\README.MD"), true);
  assert.equal(isMarkdownPath("/tmp/guide.MDX"), true);
  assert.equal(isMarkdownPath("/tmp/notes.md/outline.txt"), false);
  assert.equal(isMarkdownPath("/tmp/notes.md.txt"), false);
  assert.equal(isMarkdownPath("/tmp/app.tsx"), false);

  assert.equal(isHtmlPath("/tmp/report.html"), true);
  assert.equal(isHtmlPath("C:\\repo\\DEMO.HTM"), true);
  assert.equal(isHtmlPath("/tmp/report.html/notes.txt"), false);
  assert.equal(isHtmlPath("/tmp/report.html.bak"), false);
  assert.equal(isHtmlPath("/tmp/app.tsx"), false);
});
test("a reference can be previewed and revealed without granting system-app access", async () => {
  const { fileCapabilities, getAudioMime, getVideoMime, getDocumentMime, delimitedFormat } = await loadSubject();
  assert.equal(getAudioMime("music.weba"), "audio/webm");
  assert.equal(getAudioMime("clip.webm"), null);
  assert.equal(getVideoMime("clip.webm"), "video/webm");
  assert.equal(getVideoMime("clip.MP4"), "video/mp4");
  assert.equal(getDocumentMime("book.xlsx"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(delimitedFormat("rows.TSV"), "tsv");
  for (const name of ["book.xlsx", "clip.mp4", "clip.webm", "data.csv", "data.tsv"]) {
    assert.equal(fileCapabilities(name).canSystemOpen, true);
    const readonly = fileCapabilities(name, "reference");
    assert.equal(readonly.canPreview, true);
    assert.equal(readonly.canSystemOpen, false);
    assert.equal(readonly.canReveal, true);
    assert.equal(readonly.canDownload, true);
    const denied = fileCapabilities(name, "denied");
    assert.equal(denied.canPreview || denied.canSystemOpen || denied.canReveal || denied.canDownload, false);
  }
  assert.equal(fileCapabilities("setup.exe").canDownload, false);
  assert.equal(fileCapabilities("file.constructor").viewer, "text");
});
