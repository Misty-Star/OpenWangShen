// Require exhausted capacity. A policy stating the allowed count can appear before any application.
export function quotaReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  for (const sentence of value.replace(/<[^>]*>/g, " ").split(/[。！？!\n]/)) {
    const text = sentence.replace(/\s+/g, " ").trim();
    if (!text || text.length > 220 || !/投递|申请|岗位|职位/.test(text))
      continue;
    if (/尚未|未达到|未达上限|还可(?:以)?投递\s*[1-9]|如果|若达到/.test(text))
      continue;
    if (
      /(?:已(?:经)?达(?:到)?|已满|已超(?:过)?).{0,45}(?:上限|限额|最大(?:数量|数目))|(?:投递|申请|岗位|职位).{0,25}(?:名额已(?:满|用完)|次数已用完)|(?:无法|不能|不可)(?:再|继续)投递.{0,35}(?:上限|最多)|(?:最多|仅)(?:可|能)?(?:申请|投递).{0,25}(?:无法|不能|不可)(?:再|继续)投递/.test(
        text,
      )
    )
      return text;
  }
  return null;
}
