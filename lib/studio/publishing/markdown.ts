// Titles may come from an imported app and step output can be arbitrary
// model text. Only headings in the export template should read as evidence.
export function cleanLine(value:string) {
  return value.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu," ").trim();
}
const backtick=String.fromCharCode(96);
function marker(value:string,minimum:number) {
  let run=0,longest=minimum-1;
  for (const ch of value) {
    run=ch===backtick ? run+1 : 0;
    if (run>longest) longest=run;
  }
  return backtick.repeat(longest+1);
}
export function literal(value:string) {
  const clean=cleanLine(value);
  const fence=marker(clean,1);
  return fence+" "+clean+" "+fence;
}
export function verbatim(value:string) {
  const clean=value.replace(/\r\n?|[\u2028\u2029]/gu,"\n")
    .replace(/[\p{Bidi_Control}\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu," ");
  const fence=marker(clean,3);
  return fence+"text\n"+clean+"\n"+fence;
}
