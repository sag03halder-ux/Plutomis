// Pairing a browser: trades the one-time code for a device token, asking for the tools too. A server from before the tools refuses the
// unknown field with a 400 that is not "invalid_code" (the code is checked after the body, so it is still unused): then pair without it.
export async function pairWithCode(api, code, label) {
  try {
    return await api.exchange(code, label, ["tools"]);
  } catch (err) {
    if (err?.status === 400 && err?.code !== "invalid_code") return api.exchange(code, label);
    throw err;
  }
}

export function deviceLabel(nav) {
  const brand = nav?.userAgentData?.brands?.find((b) => !/Not/.test(b.brand))?.brand ?? "Chrome";
  return `${brand} on ${nav?.platform || "this computer"}`;
}
