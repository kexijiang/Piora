import JSZip from "jszip";

export function pdfFixture() {
  const stream = "BT /F1 12 Tf 20 100 Td (Piora workspace) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let content = "%PDF-1.4\n";
  const offsets = objects.map((obj, i) => {
    const offset = content.length;
    content += (i + 1) + " 0 obj\n" + obj + "\nendobj\n";
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  const table = content.length;
  content += "xref\n0 6\n0000000000 65535 f \n" + offsets.join("") + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + table + "\n%%EOF\n";
  return Buffer.from(content);
}

export async function documentFixtures() {
  const word = new JSZip(), excel = new JSZip();
  word.file("[Content_Types].xml",'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  word.file("_rels/.rels",'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  word.file("word/document.xml",'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>纸质校样寄出时间，周三下午三点。详见附件 [9]。</w:t></w:r></w:p></w:body></w:document>');
  excel.file("xl/sharedStrings.xml",'<sst><si><t>DO_NOT_SHARE_SCOPE 校样寄出</t></si></sst>');
  excel.file("xl/worksheets/sheet1.xml",'<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="inlineStr"><is><t>印数</t></is></c><c><f>6*200</f><v>1200</v></c></row></sheetData></worksheet>');
  const zip = data => data.generateAsync({type:"nodebuffer",compression:"DEFLATE"});
  return [
    {name:"稿件流程.docx",mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",buffer:await zip(word)},
    {name:"内部明细.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:await zip(excel)},
    {name:"guide.pdf",mimeType:"application/pdf",buffer:pdfFixture()},
    {name:"忽略.dat",mimeType:"application/octet-stream",buffer:Buffer.from("do not persist")},
  ];
}

/** An empty cover, a reordered data worksheet and a hidden archive. Data
 * contains sparse cells, rich text, a hidden column, a hidden row and dates. */
export async function tableWorkbook(macDates=false) {
  const file = new JSZip();
  const workbook = '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="'+Number(macDates)+
    '"/><sheets><sheet name="说明" sheetId="1" r:id="cover"/><sheet name="校对进度" sheetId="2" r:id="main"/>'+
    '<sheet name="旧稿" sheetId="3" r:id="old" state="veryHidden"/></sheets></workbook>';
  file.file("xl/workbook.xml",workbook);
  file.file("xl/_rels/workbook.xml.rels",'<Relationships><Relationship Id="main" Target="/xl/worksheets/sheet1.xml"/>'+
    '<Relationship Id="cover" Target="worksheets/sheet2.xml"/><Relationship Id="old" Target="worksheets/sheet3.xml"/></Relationships>');
  file.file("xl/styles.xml",'<styleSheet><numFmts><numFmt numFmtId="164" formatCode="00000"/></numFmts><cellXfs>'+
    '<xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>');
  file.file("xl/sharedStrings.xml",'<sst><si><r><t>澄</t></r><r><t>江</t></r><rPh><t>IGNORE</t></rPh></si><si><t>待校</t></si></sst>');
  file.file("xl/worksheets/sheet2.xml",'<worksheet><sheetData><row><c t="inlineStr"><is><t>请选择第二张工作表</t></is></c></row></sheetData></worksheet>');
  file.file("xl/worksheets/sheet3.xml",'<worksheet><sheetData><row><c t="str"><v>PRIVATE_SHEET</v></c></row></sheetData></worksheet>');
  const date = (Date.UTC(2026,10,18)-(macDates?Date.UTC(1904,0,1):Date.UTC(1899,11,30)))/86400000;
  const headers = ["编号","书稿","状态","私人电话","校对日期","页数","补充"];
  const head = headers.map((v,i)=>'<c r="'+String.fromCharCode(65+i)+'1" t="inlineStr"><is><t>'+v+'</t></is></c>').join("");
  const data = [
    '<c r="A2" s="2"><v>13</v></c><c r="B2" t="s"><v>0</v></c><c r="C2" t="s"><v>1</v></c><c r="D2" t="str"><v>PRIVATE_COLUMN</v></c>'+
      '<c r="E2" s="1"><v>'+date+'</v></c><c r="F2"><f>12*10</f><v>120</v></c>',
    '<c r="A3" s="2"><v>15</v></c><c r="B3" t="str"><v>枫林</v></c><c r="C3" t="str"><v>已校</v></c>'+
      '<c r="F3"><v>82</v></c><c r="G3"><f>PRIVATE_EXPRESSION()</f></c>',
    '<c r="A4" t="str"><v>PRIVATE_ROW</v></c>',
  ];
  file.file("xl/worksheets/sheet1.xml",'<worksheet><cols><col min="4" max="4" hidden="1"/></cols><sheetData><row>'+head+
    '</row><row>'+data[0]+'</row><row>'+data[1]+'</row><row hidden="true">'+data[2]+'</row></sheetData></worksheet>');
  return file.generateAsync({type:"nodebuffer",compression:"DEFLATE"});
}
