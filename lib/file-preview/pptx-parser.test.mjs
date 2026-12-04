import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": path.resolve(".") },
});

const { parsePptxBuffer, parsePresentationPreview } = await jiti.import("./pptx-parser.ts");
const { parseLegacyPptBuffer } = await jiti.import("./ppt-legacy-parser.ts");
const { parseXml, textContent } = await jiti.import("./xml.ts");

// Valid 1x1 red PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function buildSamplePptxBuffer(configure = () => {}) {
  const zip = new JSZip();

  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst>
  <p:sldIdLst>
    <p:sldId id="256" r:id="rIdS2"/>
    <p:sldId id="257" r:id="rIdS1"/>
    <p:sldId id="258" r:id="rIdS3"/>
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`,
  );

  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdMaster" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rIdS1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rIdS2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rIdS3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
</Relationships>`,
  );

  zip.file(
    "ppt/theme/theme1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="PioraTheme">
  <a:themeElements>
    <a:clrScheme name="Custom">
      <a:dk1><a:srgbClr val="111827"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1F2937"/></a:dk2>
      <a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
      <a:accent2><a:srgbClr val="10B981"/></a:accent2>
      <a:accent3><a:srgbClr val="F59E0B"/></a:accent3>
      <a:accent4><a:srgbClr val="EF4444"/></a:accent4>
      <a:accent5><a:srgbClr val="8B5CF6"/></a:accent5>
      <a:accent6><a:srgbClr val="EC4899"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink>
      <a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="CustomFonts">
      <a:majorFont><a:latin typeface="Segoe UI"/><a:ea typeface="Microsoft YaHei"/></a:majorFont>
      <a:minorFont><a:latin typeface="Inter"/><a:ea typeface="Microsoft YaHei"/></a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>`,
  );

  zip.file(
    "ppt/slideMasters/slideMaster1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sldMaster xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Top Accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="95250"/></a:xfrm>
          <a:prstGeom prst="rect"/>
          <a:solidFill><a:schemeClr val="accent1"/></a:solidFill>
        </p:spPr>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:txStyles>
    <p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="3600" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle>
    <p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:bodyStyle>
  </p:txStyles>
</p:sldMaster>`,
  );

  zip.file(
    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdTheme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`,
  );

  zip.file(
    "ppt/slideLayouts/slideLayout1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="609600" y="381000"/><a:ext cx="10972800" cy="952500"/></a:xfrm>
          <a:prstGeom prst="rect"/>
        </p:spPr>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sldLayout>`,
  );

  zip.file(
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdMaster" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
  );

  // Slide 2 is listed FIRST in sldIdLst to verify presentation order beats filename order!
  zip.file(
    "ppt/slides/slide2.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody>
          <a:bodyPr anchor="ctr"/>
          <a:p><a:r><a:t>第一页：架构概览</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="609600" y="1524000"/><a:ext cx="10972800" cy="3048000"/></a:xfrm>
          <a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 10000"/></a:avLst></a:prstGeom>
          <a:solidFill><a:schemeClr val="accent1"><a:tint val="15000"/></a:schemeClr></a:solidFill>
          <a:ln w="19050"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:ln>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/>
          <a:p>
            <a:pPr algn="l"><a:buChar char="•"/></a:pPr>
            <a:r><a:rPr sz="2000" b="1"/><a:t>核心亮点：</a:t></a:r>
            <a:r><a:rPr sz="2000"><a:hlinkClick r:id="rIdLink"/></a:rPr><a:t>查看文档</a:t></a:r>
          </a:p>
          <a:p>
            <a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>
            <a:r><a:rPr sz="1800"/><a:t>支持主题色与渐变</a:t></a:r>
          </a:p>
          <a:p>
            <a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>
            <a:fld type="slidenum"><a:t>99</a:t></a:fld>
          </a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`,
  );

  zip.file(
    "ppt/slides/_rels/slide2.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLayout" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
  <Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/docs" TargetMode="External"/>
</Relationships>`,
  );

  zip.file(
    "ppt/notesSlides/notesSlide1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>演讲者备注：强调无依赖纯 TS 解析。</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`,
  );

  // Slide 1 (second in presentation order): image with crop, table with gridSpan, group, connector
  zip.file("ppt/media/pixel.png", TINY_PNG);
  zip.file(
    "ppt/slides/slide1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="2" name="Logo" descr="Red dot"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill>
          <a:blip r:embed="rIdImg"><a:alphaModFix amt="80000"/></a:blip>
          <a:srcRect l="10000" t="0" r="10000" b="0"/>
        </p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="476250" y="476250"/><a:ext cx="1905000" cy="1428750"/></a:xfrm>
          <a:prstGeom prst="roundRect"/>
        </p:spPr>
      </p:pic>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="3" name="Metrics"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="2857500" y="476250"/><a:ext cx="5715000" cy="1905000"/></p:xfrm>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
            <a:tbl>
              <a:tblPr firstRow="1" bandRow="1"/>
              <a:tblGrid><a:gridCol w="2857500"/><a:gridCol w="2857500"/></a:tblGrid>
              <a:tr h="762000">
                <a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:t>合并表头</a:t></a:r></a:p></a:txBody></a:tc>
                <a:tc hMerge="1"/>
              </a:tr>
              <a:tr h="762000">
                <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Q1</a:t></a:r></a:p></a:txBody></a:tc>
                <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>128</a:t></a:r></a:p></a:txBody></a:tc>
              </a:tr>
            </a:tbl>
          </a:graphicData>
        </a:graphic>
      </p:graphicFrame>
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="4" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr>
          <a:xfrm>
            <a:off x="952500" y="3810000"/><a:ext cx="3810000" cy="1905000"/>
            <a:chOff x="0" y="0"/><a:chExt cx="1905000" cy="952500"/>
          </a:xfrm>
        </p:grpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="5" name="ChildBox"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr>
            <a:xfrm><a:off x="95250" y="95250"/><a:ext cx="952500" cy="476250"/></a:xfrm>
            <a:prstGeom prst="rect"/>
            <a:solidFill><a:srgbClr val="10B981"/></a:solidFill>
          </p:spPr>
          <p:txBody><a:bodyPr/><a:p><a:r><a:t>组内元素</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </p:grpSp>
      <p:cxnSp>
        <p:nvCxnSpPr><p:cNvPr id="6" name="Arrow"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
        <p:spPr>
          <a:xfrm><a:off x="5715000" y="4286250"/><a:ext cx="1905000" cy="0"/></a:xfrm>
          <a:ln w="25400"><a:solidFill><a:srgbClr val="EF4444"/></a:solidFill><a:tailEnd type="triangle"/></a:ln>
        </p:spPr>
      </p:cxnSp>
    </p:spTree>
  </p:cSld>
</p:sld>`,
  );

  zip.file(
    "ppt/slides/_rels/slide1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLayout" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/pixel.png"/>
</Relationships>`,
  );

  // Slide 3: hidden slide with chart & gradient background
  zip.file(
    "ppt/charts/chart1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:p><a:r><a:t>季度增长</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:barDir val="col"/>
        <c:ser>
          <c:tx><c:v>营收</c:v></c:tx>
          <c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>42</c:v></c:pt><c:pt idx="1"><c:v>88</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`,
  );

  zip.file(
    "ppt/slides/slide3.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld show="0" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
  <p:cSld>
    <p:bg>
      <p:bgPr>
        <a:gradFill>
          <a:gsLst>
            <a:gs pos="0"><a:srgbClr val="EFF6FF"/></a:gs>
            <a:gs pos="100000"><a:srgbClr val="DBEAFE"/></a:gs>
          </a:gsLst>
          <a:lin ang="5400000"/>
        </a:gradFill>
      </p:bgPr>
    </p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="2" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="952500" y="952500"/><a:ext cx="7620000" cy="4762500"/></p:xfrm>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
            <c:chart r:id="rIdChart"/>
          </a:graphicData>
        </a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`,
  );

  zip.file(
    "ppt/slides/_rels/slide3.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLayout" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rIdChart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
</Relationships>`,
  );

  await configure(zip);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

async function editPart(zip, name, edit) {
  zip.file(name, edit(await zip.file(name).async("string")));
}

function buildRecord(verInst, recType, payload) {
  const header = Buffer.alloc(8);
  header.writeUInt16LE(verInst, 0);
  header.writeUInt16LE(recType, 2);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

function buildMinimalLegacyPptBuffer(sectorSize = 512) {
  // Build PowerPoint Document stream > 4096 bytes so it uses regular FAT sectors cleanly.
  const slide1Persist = buildRecord(0, 0x03f3, Buffer.alloc(20));
  const titleHeader = buildRecord(0, 0x0f9f, Buffer.from([0, 0, 0, 0])); // Title
  const titleText = buildRecord(0, 0x0fa0, Buffer.from("旧版演示文稿标题", "utf16le"));
  const bodyHeader = buildRecord(0, 0x0f9f, Buffer.from([1, 0, 0, 0])); // Body
  const bodyText = buildRecord(0, 0x0fa8, Buffer.from("Legacy ASCII bullet line", "latin1"));

  const slide2Persist = buildRecord(0, 0x03f3, Buffer.alloc(20));
  const s2Title = buildRecord(0, 0x0fa0, Buffer.from("第二页内容", "utf16le"));

  const slwt = buildRecord(
    0x000f,
    0x0ff0,
    Buffer.concat([slide1Persist, titleHeader, titleText, bodyHeader, bodyText, slide2Persist, s2Title]),
  );
  return buildPowerPointCompoundFile(slwt, sectorSize);
}

function buildPowerPointCompoundFile(records, sectorSize, currentUser) {
  const streamSectors = Math.ceil(4608 / sectorSize);
  const pptStream = Buffer.alloc(streamSectors * sectorSize);
  records.copy(pptStream, 0);

  // CFBF layout:
  // Header sector
  // Sector 0: FAT
  // Sector 1: Directory
  // Remaining sectors: PowerPoint Document stream in the regular FAT
  const header = Buffer.alloc(sectorSize, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 24);
  header.writeUInt16LE(sectorSize === 512 ? 3 : 4, 26);
  header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(Math.log2(sectorSize), 30);
  header.writeUInt16LE(6, 32); // miniSectorShift = 6 (64B)
  header.writeUInt32LE(1, 44); // FAT sector count = 1
  if (sectorSize !== 512) header.writeUInt32LE(1, 40); // Directory sector count for CFB v4
  header.writeUInt32LE(1, 48); // first directory sector = 1
  header.writeUInt32LE(4096, 56); // mini stream cutoff = 4096
  header.writeUInt32LE(currentUser ? streamSectors + 2 : 0xfffffffe, 60);
  header.writeUInt32LE(currentUser ? 1 : 0, 64);
  header.writeUInt32LE(0xfffffffe, 68); // first DIFAT = ENDOFCHAIN
  header.writeUInt32LE(0, 72); // DIFAT count = 0
  for (let i = 0; i < 109; i++) {
    header.writeUInt32LE(i === 0 ? 0 : 0xffffffff, 76 + i * 4);
  }

  const fat = Buffer.alloc(sectorSize, 0xff);
  fat.writeUInt32LE(0xfffffffd, 0 * 4); // sector 0 = FATSECT
  fat.writeUInt32LE(0xfffffffe, 1 * 4); // sector 1 = ENDOFCHAIN (dir)
  for (let s = 2; s <= streamSectors; s++) {
    fat.writeUInt32LE(s + 1, s * 4);
  }
  fat.writeUInt32LE(0xfffffffe, (streamSectors + 1) * 4);

  const dir = Buffer.alloc(sectorSize, 0);
  // Entry 0: Root Entry
  const rootName = Buffer.from("Root Entry\0", "utf16le");
  rootName.copy(dir, 0);
  dir.writeUInt16LE(rootName.length, 64);
  dir[66] = 5; // root
  dir.writeUInt32LE(0xfffffffe, 116);
  dir.writeUInt32LE(0, 120);

  // Entry 1: PowerPoint Document
  const streamName = Buffer.from("PowerPoint Document\0", "utf16le");
  streamName.copy(dir, 128);
  dir.writeUInt16LE(streamName.length, 128 + 64);
  dir[128 + 66] = 2; // stream
  dir.writeUInt32LE(2, 128 + 116); // startSector = 2
  dir.writeUInt32LE(pptStream.length, 128 + 120);

  if (!currentUser) return Buffer.concat([header, fat, dir, pptStream]);

  const miniFatSector = streamSectors + 2;
  const miniStreamSector = miniFatSector + 1;
  fat.writeUInt32LE(0xfffffffe, miniFatSector * 4);
  fat.writeUInt32LE(0xfffffffe, miniStreamSector * 4);
  dir.writeUInt32LE(miniStreamSector, 116);
  dir.writeUInt32LE(64, 120);
  const userName = Buffer.from("Current User\0", "utf16le");
  userName.copy(dir, 256);
  dir.writeUInt16LE(userName.length, 256 + 64);
  dir[256 + 66] = 2;
  dir.writeUInt32LE(currentUser.length, 256 + 120);
  const miniFat = Buffer.alloc(sectorSize, 0xff);
  miniFat.writeUInt32LE(0xfffffffe);
  const miniStream = Buffer.alloc(sectorSize);
  currentUser.copy(miniStream);
  return Buffer.concat([header, fat, dir, pptStream, miniFat, miniStream]);
}

test("parses PPTX slide order, theme colors, placeholders, images, tables, groups, connectors, charts, and notes", async () => {
  const buf = await buildSamplePptxBuffer();
  const preview = await parsePptxBuffer(buf, "demo.pptx");

  assert.equal(preview.format, "pptx");
  assert.equal(preview.fileName, "demo.pptx");
  assert.equal(preview.slideWidth, 1280);
  assert.equal(preview.slideHeight, 720);
  assert.equal(preview.slides.length, 3);

  // Slide 1 comes from slide2.xml per sldIdLst ordering
  const s1 = preview.slides[0];
  assert.equal(s1.index, 1);
  assert.equal(s1.background?.kind, "solid");
  assert.equal(s1.notes, "演讲者备注：强调无依赖纯 TS 解析。");

  // Master decorative accent bar + inherited title placeholder + rounded body shape
  const titleShape = s1.elements.find(
    (el) => el.kind === "shape" && el.textBody?.paragraphs.some((p) => p.runs.some((r) => r.text.includes("第一页：架构概览"))),
  );
  assert.ok(titleShape && titleShape.kind === "shape");
  assert.equal(titleShape.x, 64);
  assert.equal(titleShape.y, 40);
  assert.equal(titleShape.textBody?.paragraphs[0]?.runs[0]?.bold, true);

  const bodyShape = s1.elements.find(
    (el) => el.kind === "shape" && el.geometry === "roundRect",
  );
  assert.ok(bodyShape && bodyShape.kind === "shape");
  assert.equal(bodyShape.stroke?.color, "#2563eb");
  assert.equal(bodyShape.textBody?.paragraphs[0]?.bullet, "•");
  assert.equal(bodyShape.textBody?.paragraphs[0]?.runs[1]?.link, "https://example.com/docs");
  assert.equal(bodyShape.textBody?.paragraphs[1]?.bullet, "1.");
  assert.equal(bodyShape.textBody?.paragraphs[2]?.bullet, "2.");
  assert.equal(bodyShape.textBody?.paragraphs[2]?.runs[0]?.text, "1"); // slidenum resolved to slide 1

  // Slide 2: image with crop/opacity, table with merged header, group child scaled 2x, connector with tail arrow
  const s2 = preview.slides[1];
  const img = s2.elements.find((el) => el.kind === "image");
  assert.ok(img && img.kind === "image");
  assert.equal(preview.media[img.mediaId], `data:image/png;base64,${TINY_PNG.toString("base64")}`);
  assert.equal(img.alt, "Red dot");
  assert.equal(img.opacity, 0.8);
  assert.deepEqual(img.crop, { top: 0, right: 0.1, bottom: 0, left: 0.1 });

  const table = s2.elements.find((el) => el.kind === "table");
  assert.ok(table && table.kind === "table");
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0][0].colSpan, 2);
  assert.equal(table.rows[0][1].hidden, true);
  assert.equal(table.rows[1][1].textBody?.paragraphs[0]?.runs[0]?.text, "128");

  const group = s2.elements.find((el) => el.kind === "group");
  assert.ok(group);
  const groupChild = group.elements.find(
    (el) => el.kind === "shape" && el.textBody?.paragraphs[0]?.runs[0]?.text === "组内元素",
  );
  assert.ok(groupChild && groupChild.kind === "shape");
  // Group is at x=100, y=400, 400x200 with chExt 200x100 => 2x scale, child off (10,10) => (120,420), size (200,100)
  const groupScaleX = group.width / group.childWidth;
  const groupScaleY = group.height / group.childHeight;
  assert.equal(group.x + (groupChild.x - group.childX) * groupScaleX, 120);
  assert.equal(group.y + (groupChild.y - group.childY) * groupScaleY, 420);
  assert.equal(groupChild.width * groupScaleX, 200);
  assert.equal(groupChild.height * groupScaleY, 100);

  const connector = s2.elements.find((el) => el.kind === "connector");
  assert.ok(connector && connector.kind === "connector");
  assert.equal(connector.stroke.color, "#ef4444");
  assert.equal(connector.endArrow, true);

  // Slide 3: hidden flag, linear gradient background, column chart
  const s3 = preview.slides[2];
  assert.equal(s3.hidden, true);
  assert.deepEqual(s3.background, {
    kind: "gradient", angle: 90, radial: false,
    stops: [{ position: 0, color: "#eff6ff" }, { position: 1, color: "#dbeafe" }],
  });
  const chart = s3.elements.find((el) => el.kind === "chart");
  assert.ok(chart && chart.kind === "chart");
  assert.equal(chart.chartType, "column");
  assert.equal(chart.title, "季度增长");
  assert.deepEqual(chart.categories, ["Q1", "Q2"]);
  assert.deepEqual(chart.series[0]?.values, [42, 88]);
});

test("parses legacy OLE2 .ppt binary files into text slide previews", () => {
  const buf = buildMinimalLegacyPptBuffer();
  const preview = parseLegacyPptBuffer(buf, "legacy.ppt");

  assert.equal(preview.format, "ppt");
  assert.ok(preview.warnings.includes("legacyPptTextMode"));
  assert.equal(preview.slides.length, 2);

  const slide1Texts = preview.slides[0].elements
    .filter((el) => el.kind === "shape")
    .flatMap((el) => el.textBody?.paragraphs ?? [])
    .flatMap((p) => p.runs.map((r) => r.text));
  assert.ok(slide1Texts.some((t) => t.includes("旧版演示文稿标题")));
  assert.ok(slide1Texts.some((t) => t.includes("Legacy ASCII bullet line")));

  const slide2Texts = preview.slides[1].elements
    .filter((el) => el.kind === "shape")
    .flatMap((el) => el.textBody?.paragraphs ?? [])
    .flatMap((p) => p.runs.map((r) => r.text));
  assert.ok(slide2Texts.some((t) => t.includes("第二页内容")));
});

test("inherits indexed placeholders and applies the layout and slide color overrides", async () => {
  const buf = await buildSamplePptxBuffer(async (zip) => {
    await editPart(zip, "ppt/slideLayouts/slideLayout1.xml", (xml) => xml
      .replace('type="title"', 'type="title" idx="4"')
      .replace('<a:prstGeom prst="rect"/>', '<a:prstGeom prst="rect"/><a:solidFill><a:schemeClr val="accent1"/></a:solidFill>')
      .replace("</p:sldLayout>", '<p:clrMapOvr><a:overrideClrMapping tx1="accent2" accent1="accent2"/></p:clrMapOvr></p:sldLayout>'));
    await editPart(zip, "ppt/slides/slide2.xml", (xml) => xml
      .replace('type="title"', 'idx="4"')
      .replace('<a:bodyPr anchor="ctr"/>', '<a:bodyPr/>')
      .replace("</p:sld>", '<p:clrMapOvr><a:overrideClrMapping tx1="accent3" accent1="accent3"/></p:clrMapOvr></p:sld>'));
  });
  const { slides } = await parsePptxBuffer(buf, "overrides.pptx");
  const [masterShape, title, body] = slides[0].elements;
  assert.equal(masterShape.fill.color, "#f59e0b");
  assert.equal(title.x, 64);
  assert.equal(title.fill.color, "#f59e0b");
  assert.equal(title.textBody.paragraphs[0].runs[0].color, "#f59e0b");
  assert.equal(title.textBody.paragraphs[0].runs[0].bold, true);
  assert.equal(body.stroke.color, "#f59e0b");
  assert.equal(slides[1].elements[0].fill.color, "#10b981");
});

test("resolves theme background fill references and keeps themed connectors beside an empty table", async () => {
  const buf = await buildSamplePptxBuffer(async (zip) => {
    await editPart(zip, "ppt/theme/theme1.xml", (xml) => xml.replace(
      "</a:themeElements>",
      '<a:fmtScheme><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements>',
    ));
    await editPart(zip, "ppt/slides/slide1.xml", (xml) => xml
      .replace("<p:cSld>", '<p:cSld><p:bg><p:bgRef idx="1001"><a:srgbClr val="204080"/></p:bgRef></p:bg>')
      .replace(/<a:tbl>[\s\S]*?<\/a:tbl>/, "<a:tbl><a:tblGrid/></a:tbl>")
      .replace(/<a:ln w="25400">[\s\S]*?<\/a:ln>/, "")
      .replace("</p:cxnSp>", '<p:style><a:lnRef idx="1"><a:schemeClr val="accent2"/></a:lnRef></p:style></p:cxnSp>'));
  });
  const { slides } = await parsePptxBuffer(buf, "style-matrix.pptx");
  assert.deepEqual(slides[1].background, { kind: "solid", color: "#102040" });
  assert.equal(slides[1].elements.some((element) => element.kind === "table"), false);
  assert.equal(slides[1].elements.find((element) => element.kind === "connector")?.stroke.color, "#10b981");
});

test("preserves table merge coverage, accepts percentage crops, and keeps sparse chart indices", async () => {
  const buf = await buildSamplePptxBuffer(async (zip) => {
    await editPart(zip, "ppt/slides/slide1.xml", (xml) => xml
      .replace('l="10000" t="0" r="10000"', 'l="25%" t="5%" r="10000"')
      .replace('gridSpan="2"', 'gridSpan="2" rowSpan="2"')
      .replace('<a:tc hMerge="1"/>', '<a:tc hMerge="1" rowSpan="2"/>')
      .replace("<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Q1", '<a:tc vMerge="1" gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:t>Q1')
      .replace("<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>128", '<a:tc vMerge="1" hMerge="1"><a:txBody><a:bodyPr/><a:p><a:r><a:t>128'));
    await editPart(zip, "ppt/charts/chart1.xml", (xml) => xml
      .replace('<c:pt idx="0"><c:v>42</c:v>', '<c:pt idx="2"><c:v>-42</c:v>'));
  });
  const { slides } = await parsePptxBuffer(buf, "geometry.pptx");
  const image = slides[1].elements.find((el) => el.kind === "image");
  assert.deepEqual(image.crop, { left: 0.25, top: 0.05, right: 0.1, bottom: 0 });
  const table = slides[1].elements.find((el) => el.kind === "table");
  assert.deepEqual(table.rows[0].map((cell) => [cell.colSpan, cell.rowSpan, !!cell.hidden]), [[2, 2, false], [1, 2, true]]);
  assert.deepEqual(table.rows[1].map((cell) => cell.hidden), [true, true]);
  const chart = slides[2].elements.find((el) => el.kind === "chart");
  assert.deepEqual(chart.categories, ["Q1", "Q2", "3"]);
  assert.deepEqual(chart.series[0].values, [null, 88, -42]);
});

test("rejects invalid XML structure and DTDs while preserving ordinary text and emoji", () => {
  assert.equal(textContent(parseXml("<a:t>Hello &amp; &#x1f44b;<![CDATA[ <world>]]></a:t>")), "Hello & 👋 <world>");
  assert.equal(parseXml("<presentation><slide></presentation>"), null);
  assert.equal(parseXml("<!DOCTYPE presentation><presentation/>"), null);
  assert.equal(parseXml("<root/><root/>"), null);
  assert.equal(parseXml("<a>".repeat(80) + "</a>".repeat(80)), null);
});

test("enforces the XML part budget on a compressed presentation", async () => {
  const buf = await buildSamplePptxBuffer(async (zip) => {
    zip.file("ppt/presentation.xml", "<presentation/>" + " ".repeat(10 * 1024 * 1024));
  });
  assert.ok(buf.length < 100_000);
  await assert.rejects(() => parsePptxBuffer(buf, "over-limit.pptx"), /XML.*limit/i);
});

test("keeps slide counts bounded and does not reopen external parts inside the archive", async () => {
  const zip = new JSZip();
  zip.file("ppt/presentation.xml", "<presentation/>");
  for (let i = 1; i <= 201; i++) zip.file(`ppt/slides/slide${i}.xml`, "<sld/>");
  const deck = await parsePptxBuffer(await zip.generateAsync({ type: "nodebuffer" }), "many.pptx");
  assert.equal(deck.slides.length, 200);
  assert.equal(deck.truncated, true);
  assert.ok(deck.warnings.includes("truncatedSlides:200"));

  const buf = await buildSamplePptxBuffer(async (pack) => {
    await editPart(pack, "ppt/slides/_rels/slide1.xml.rels", (xml) => xml
      .replace('Target="../media/pixel.png"', 'Target="ppt/media/pixel.png" TargetMode="External"'));
  });
  const external = await parsePptxBuffer(buf, "external.pptx");
  assert.equal(external.slides[1].elements.some((el) => el.kind === "image"), false);
});

test("serializes shared media once and drops images above the decompressed part limit", async () => {
  const buf = await buildSamplePptxBuffer(async (zip) => {
    await editPart(zip, "ppt/slides/slide1.xml", (xml) => {
      const picture = xml.match(/<p:pic>[\s\S]*?<\/p:pic>/)[0];
      return xml.replace(picture, picture + picture + picture.replace("rIdImg", "rIdLarge"));
    });
    await editPart(zip, "ppt/slides/_rels/slide1.xml.rels", (xml) => xml.replace(
      "</Relationships>",
      '<Relationship Id="rIdLarge" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/large.png"/></Relationships>',
    ));
    zip.file("ppt/media/large.png", Buffer.alloc(8 * 1024 * 1024 + 1));
  });
  const deck = await parsePptxBuffer(buf, "media.pptx");
  const images = deck.slides[1].elements.filter((el) => el.kind === "image");
  assert.equal(images.length, 2);
  assert.equal(images[0].mediaId, images[1].mediaId);
  assert.equal(Object.keys(deck.media).length, 1);
  assert.equal(Object.values(deck.media)[0], `data:image/png;base64,${TINY_PNG.toString("base64")}`);
  assert.ok(deck.warnings.includes("mediaBudgetExceeded"));
});

test("previews regular FAT streams in CFB v4 and rejects an incomplete OLE2 stream", () => {
  const buf = buildMinimalLegacyPptBuffer(4096);
  const deck = parseLegacyPptBuffer(buf, "cfb-v4.ppt");
  assert.equal(deck.slides.length, 2);
  assert.equal(deck.slides[1].elements[0].textBody.paragraphs[0].runs[0].text, "第二页内容");
  assert.throws(() => parseLegacyPptBuffer(buf.subarray(0, buf.length - 1), "incomplete.ppt"), /binary document stream/i);
});

test("uses the active legacy document and matches slide text boxes by persisted slide ID", () => {
  const text = (value) => buildRecord(0, 0x0fa0, Buffer.from(value, "utf16le"));
  const persisted = (id) => {
    const payload = Buffer.alloc(20);
    payload.writeUInt32LE(id);
    return buildRecord(0, 0x03f3, payload);
  };
  const document = (records) => buildRecord(0x0f, 0x03e8, buildRecord(0x0f, 0x0ff0, Buffer.concat(records)));
  const stale = document([persisted(2), text("旧版本内容")]);
  const newDocument = document([persisted(3), text("当前第一页"), persisted(2)]);
  const firstInFile = buildRecord(0x0f, 0x03ee, buildRecord(0, 0xf00d, text("第二页文本框")));
  const secondInFile = buildRecord(0x0f, 0x03ee, buildRecord(0, 0xf00d, text("第一页文本框")));
  const persistOffset = stale.length + newDocument.length + firstInFile.length + secondInFile.length;
  const map = Buffer.alloc(16);
  map.writeUInt32LE((3 << 20) | 1, 0);
  map.writeUInt32LE(stale.length, 4);
  map.writeUInt32LE(stale.length + newDocument.length, 8);
  map.writeUInt32LE(stale.length + newDocument.length + firstInFile.length, 12);
  const directory = buildRecord(0, 0x1772, map);
  const edit = Buffer.alloc(28);
  edit.writeUInt32LE(persistOffset, 12);
  edit.writeUInt32LE(1, 16);
  const user = Buffer.alloc(24);
  user.writeUInt32LE(0xe391c05f, 4);
  user.writeUInt32LE(persistOffset + directory.length, 8);
  const buf = buildPowerPointCompoundFile(
    Buffer.concat([stale, newDocument, firstInFile, secondInFile, directory, buildRecord(0, 0x0ff5, edit)]),
    512, buildRecord(0, 0x0ff6, user),
  );

  const deck = parseLegacyPptBuffer(buf, "edited.ppt");
  const slides = deck.slides.map((slide) => slide.elements.flatMap(
    (element) => element.textBody.paragraphs.flatMap((para) => para.runs.map((run) => run.text)),
  ));
  assert.deepEqual(slides, [["当前第一页", "第一页文本框"], ["第二页文本框"]]);
});

test("auto-detects misnamed .ppt containing PPTX zip and rejects invalid binary files", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piora-ppt-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const misnamedPath = path.join(dir, "actually-zip.ppt");
  fs.writeFileSync(misnamedPath, await buildSamplePptxBuffer());
  const detected = await parsePresentationPreview(misnamedPath);
  assert.equal(detected.format, "pptx");
  assert.equal(detected.slides.length, 3);

  const corruptPath = path.join(dir, "broken.pptx");
  fs.writeFileSync(corruptPath, Buffer.from("not a valid pptx archive"));
  await assert.rejects(() => parsePresentationPreview(corruptPath), /valid PPTX/i);
});
