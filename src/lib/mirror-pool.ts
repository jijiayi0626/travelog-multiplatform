/**
 * GitHub 下载加速前缀池。
 *
 * 用法：在原始 GitHub 链接前拼一个前缀即可加速，例如
 *   https://ghfast.top/https://github.com/xxx/releases/download/xxx.apk
 * 这里集中维护可用前缀，并做"并行测速 -> 排序 -> 选最快"。
 */

/** 71 条公开加速前缀（去掉带查询串、无法直接拼接的条目与重复项）；
 *  加上节点一/二共 73 条前缀，和 GitHub 直连一起共 74 个候选参与测速 */
const RAW_PREFIXES = [
  'https://cfgh.ikgy.top/',
  'https://gh.07150721.xyz/',
  'https://gh.acmsz.top/',
  'https://xsadwsd.kdns.fr/',
  'https://ghproxy.felicity.land/',
  'https://ghfile.geekertao.top/',
  'https://jiashu.1win.eu.org/',
  'https://github.mxw.qzz.io/',
  'https://git.yylx.win/',
  'https://tvv.tw/',
  'https://github-proxy.memory-echoes.cn/',
  'https://ghp.keleyaa.com/',
  'https://ghpxy.hwinzniej.top/',
  'https://js.jiangss.shop/',
  'https://gh.zwy.one/',
  'https://gh.dpik.top/',
  'https://ghproxy.imciel.com/',
  'https://ghproxy.cxkpro.top/',
  'https://gh.leiyanhui.com/',
  'https://gh.meali.top/',
  'https://gh.monlor.com/',
  'https://gitproxy.mrhjx.cn/',
  'https://gh.chjina.com/',
  'https://gh.inkchills.cn/',
  'https://github.xxlab.tech/',
  'https://gh.catmak.name/',
  'https://wget.la/',
  'https://gh.noki.icu/',
  'https://ghfast.top/',
  'https://fastgit.cc/',
  'https://github.chenc.dev/',
  'https://ghproxy.it/',
  'https://github.geekery.cn/',
  'https://github.boki.moe/',
  'https://edgeone.gh-proxy.org/',
  'https://down.mxw.qzz.io/',
  'https://hk.gh-proxy.org/',
  'https://cdn.gh-proxy.org/',
  'https://gh.sixyin.com/',
  'https://ghproxy.com/',
  'https://ghproxy.net/',
  'https://mirror.ghproxy.com/',
  'https://gh-proxy.com/',
  'https://hub.gitmirror.com/',
  'https://github.moeyy.xyz/',
  'https://github.abskoop.workers.dev/',
  'https://gh.h233.eu.org/',
  'https://ghproxy.1888866.xyz/',
  'https://ghproxy.cfd/',
  'https://gh-proxy.net/',
  'https://gh.jasonzeng.dev/',
  'https://github.tbedu.top/',
  'https://firewall.lxstd.org/',
  'https://github.ednovas.xyz/',
  'https://cdn.crashmc.com/',
  'https://gh.xxooo.cf/',
  'https://github.limoruirui.com/',
  'https://gh.llkk.cc/',
  'https://down.npee.cn/',
  'https://gh.nxnow.top/',
  'https://ghproxy.monkeyray.net/',
  'https://gh.xx9527.cn/',
  'https://gh.mzec.top/',
  'https://raw.ihtw.moe/',
  'https://cors.isteed.cc/',
  'https://gh.api.99988866.xyz/',
  'https://gh.ddlc.top/',
  'https://dl.ghpig.top/',
  'https://slink.ltd/',
  'https://mirror.houlang.cloud/',
  'https://ghproxy.vip/',
]

/** 原来的两个固定节点，保留在列表最前面（也参与测速） */
export const PREFERRED_PREFIXES = [
  'https://v6.gh-proxy.org/',
  'https://cdn.gh-proxy.com/',
]

/** 前缀池（去重、统一以 / 结尾；原有两个节点排最前） */
export const MIRROR_PREFIXES: string[] = Array.from(
  new Set(
    [...PREFERRED_PREFIXES, ...RAW_PREFIXES]
      .map((prefix) => (prefix.endsWith('/') ? prefix : `${prefix}/`))
      .filter((prefix) => prefix.startsWith('https://')),
  ),
)

export function prefixHost(prefix: string): string {
  try {
    return new URL(prefix).host
  } catch {
    return prefix
  }
}

/** 拼接加速链接；prefix 为空即 GitHub 直连 */
export function proxiedUrl(prefix: string, url: string): string {
  if (!prefix) return url
  return `${prefix.replace(/\/+$/, '')}/${url}`
}

export interface MirrorSource {
  prefix: string
  label: string
  host: string
  /** 毫秒；不可用为 Infinity */
  ms: number
}

export const DIRECT_SOURCE: MirrorSource = {
  prefix: '',
  label: 'GitHub 直连',
  host: 'github.com',
  ms: Number.POSITIVE_INFINITY,
}

const PROBE_TIMEOUT = 2200
/** 测速结果缓存 10 分钟，避免每次下载都重新探测 74 条 */
const RANK_TTL = 10 * 60_000
const rankCache = new Map<string, { at: number; list: MirrorSource[] }>()

/** 探测一次：只等到响应头就中断，返回毫秒（失败为 Infinity） */
function probeOnce(prefix: string, url: string, timeout: number): Promise<number> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeout)
  const started = performance.now()
  return fetch(proxiedUrl(prefix, url), {
    mode: 'no-cors',
    cache: 'no-store',
    signal: controller.signal,
  })
    .then(() => {
      const elapsed = performance.now() - started
      controller.abort()
      return elapsed
    })
    .catch(() => Number.POSITIVE_INFINITY)
    .finally(() => window.clearTimeout(timer))
}

/**
 * 打两次取较小值，减少一次抖动造成的误判。
 * 注意：跨域拿不到响应体，这里测的是「响应延迟」而不是下载带宽。
 */
async function probe(prefix: string, url: string, timeout: number): Promise<number> {
  const [first, second] = await Promise.all([
    probeOnce(prefix, url, timeout),
    probeOnce(prefix, url, timeout),
  ])
  return Math.min(first, second)
}

/** 并发上限：手机 WebView 上一次发 150 个请求会明显卡顿 */
const PROBE_CONCURRENCY = 12

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const runners = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      results[index] = await worker(items[index])
    }
  })
  await Promise.all(runners)
  return results
}

/** 并行测速全部线路（含直连），按响应时间升序返回 */
export async function rankMirrors(
  url: string,
  timeout = PROBE_TIMEOUT,
): Promise<MirrorSource[]> {
  if (!url) return [{ ...DIRECT_SOURCE }]
  const cached = rankCache.get(url)
  if (cached && Date.now() - cached.at < RANK_TTL) return cached.list

  const prefixes = ['', ...MIRROR_PREFIXES]
  const results = await mapLimit(prefixes, PROBE_CONCURRENCY, async (prefix) => {
    const ms = await probe(prefix, url, timeout)
    return {
      prefix,
      label: prefix ? prefixHost(prefix) : DIRECT_SOURCE.label,
      host: prefix ? prefixHost(prefix) : DIRECT_SOURCE.host,
      ms,
    }
  })
  results.sort((a, b) => a.ms - b.ms)
  rankCache.set(url, { at: Date.now(), list: results })
  return results
}

/** 可用的加速线路（不含直连），按速度升序 */
export async function fastestProxies(url: string, limit = 5): Promise<MirrorSource[]> {
  const list = await rankMirrors(url)
  return list.filter((item) => item.prefix && Number.isFinite(item.ms)).slice(0, limit)
}

/** 模型等静态资源：给出「直连优先 + 若干实测最快前缀」的候选前缀列表 */
export async function mirrorPrefixesFor(url: string, limit = 4): Promise<string[]> {
  const ranked = await fastestProxies(url, limit)
  return ranked.map((item) => item.prefix)
}
