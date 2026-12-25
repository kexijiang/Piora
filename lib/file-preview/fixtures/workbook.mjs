import JSZip from "jszip";

// The display order intentionally differs from the numbering and ZIP order.
export async function workbookFixture({ first, second, date1904, configure } = {}) {
  const zip = new JSZip();
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const packageNs = "http://schemas.openxmlformats.org/package/2006";
  zip.file("[Content_Types].xml", `<Types xmlns="${packageNs}/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
    <Override PartName="/xl/worksheets/sheet7.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    <Override PartName="/xl/strings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
    <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  </Types>`);
  zip.file("_rels/.rels", `<Relationships xmlns="${packageNs}/relationships">
    <Relationship Id="doc" Type="${office}/officeDocument" Target="xl/workbook.xml"/>
  </Relationships>`);
  zip.file("xl/workbook.xml", `<workbook xmlns="${sheet}" xmlns:r="${office}">
    <workbookPr date1904="${date1904 ? 1 : 0}"/>
    <sheets><sheet name="明细" sheetId="7" r:id="rId8"/><sheet name="Summary" sheetId="1" r:id="rId3"/></sheets>
  </workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<Relationships xmlns="${packageNs}/relationships">
    <Relationship Id="rId3" Type="${office}/worksheet" Target="/xl/worksheets/sheet1.xml"/>
    <Relationship Id="rId8" Type="${office}/worksheet" Target="worksheets/sheet7.xml"/>
    <Relationship Id="rId4" Type="${office}/sharedStrings" Target="strings.xml"/>
    <Relationship Id="rId5" Type="${office}/styles" Target="styles.xml"/>
    <Relationship Id="rId6" Type="${office}/externalLink" Target="https://invalid.example/external" TargetMode="External"/>
  </Relationships>`);
  zip.file("xl/strings.xml", `<sst xmlns="${sheet}"><si><r><t>中文</t></r><r><t>测试</t></r></si></sst>`);
  zip.file("xl/styles.xml", `<styleSheet xmlns="${sheet}"><numFmts count="1"><numFmt numFmtId="166" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>
    <cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="166"/></cellXfs></styleSheet>`);
  zip.file("xl/worksheets/sheet1.xml", second ?? `<worksheet xmlns="${sheet}"><sheetData><row r="2">
    <c r="B2" t="inlineStr"><is><t>第二页</t></is></c></row></sheetData></worksheet>`);
  zip.file("xl/worksheets/sheet7.xml", first ?? `<worksheet xmlns="${sheet}"><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>42.5</v></c><c r="D1" t="b"><v>1</v></c></row>
    <row r="3"><c r="B3" s="1"><v>45292</v></c><c r="C3" s="2"><v>45292.5</v></c>
      <c r="D3"><f>C1*2</f><v>85</v></c><c r="E3"><f>WEBSERVICE("https://invalid.example")</f><v/></c></row>
    <row r="200"><c r="AX200" t="str"><v>last</v></c><c r="AY200"><v>60</v></c></row>
    <row r="1000000"><c r="XFD1000000"><v>9</v></c></row>
  </sheetData></worksheet>`);
  await configure?.(zip);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
