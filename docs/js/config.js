/**
 * 接続先のAPIの設定．
 * ローカルで開いている場合は wrangler dev（ポート8787）に，公開時は Cloudflare Workers に接続する．
 */

/** 公開時のAPIのURL（Cloudflare Workers）． */
const PRODUCTION_API = "https://mile-stone-api.yryo1005.workers.dev";

/** ローカルとみなすホスト名． */
const LOCAL_HOSTS = ["localhost", "127.0.0.1", ""];

/**
 * 接続先のAPIのURLを決定する．URLの `?api=` で一時的に上書きできる．
 *
 * @returns {string} 末尾にスラッシュを含まないAPIのベースURL．
 */
function resolveApiBase() {
  const override = new URLSearchParams(location.search).get("api");
  if (override) return override.replace(/\/$/, "");
  return LOCAL_HOSTS.includes(location.hostname) ? `http://${location.hostname || "localhost"}:8787` : PRODUCTION_API;
}

export const API_BASE = resolveApiBase();
