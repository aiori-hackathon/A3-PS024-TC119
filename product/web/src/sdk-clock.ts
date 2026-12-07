// Client-side proof construction only. Gateway/Redis remain time authority.
export function nonceValidationTime(issuedMs:number,localMs:number):number{
  if(!Number.isSafeInteger(issuedMs)||!Number.isSafeInteger(localMs)||issuedMs<0||localMs<0||issuedMs>localMs+1000)
    throw new Error('client-clock-skew');
  return Math.max(issuedMs,localMs);
}
