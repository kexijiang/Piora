/** Providers sometimes wrap an HTTP 413 in a gateway's HTTP 502 message. */
export function isRoomContextLimit(detail: string) {
  return /\b413\b|input too long|payload too large|exceed(?:ed|s)? (?:the )?max(?:imum)? input length|context[_ ](?:length[_ ]exceeded|window (?:limit|exceeded)|too long)|maximum context length|上下文.{0,10}(?:超出|过长|超限)/iu.test(detail);
}
