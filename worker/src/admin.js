/**
 * 管理者向けの機能（ユーザーの削除）．
 * 管理者の指定は D1 の users.is_admin で行い，API からは変更できない（scripts/set_admin.sh を用いる）．
 */
import { authorizeAdmin } from "./auth.js";
import { fail, json } from "./http.js";

/**
 * リクエストの本文をJSONとして読み込む．本文が無い場合や不正な場合は null を返す．
 *
 * @param {Request} request - 受信したリクエスト．
 * @returns {Promise<object|null>} 本文のオブジェクト．
 */
async function readOptionalJson(request) {
  const text = await request.text();
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return typeof v === "object" && v !== null ? v : null;
  } catch {
    return null;
  }
}

/**
 * DELETE /api/admin/users/:userId：ユーザーと，そのボード，変更履歴，編集用トークン，適用済みのリンクの記録を削除する．
 * 管理者は削除できない．
 *
 * @param {Request} request - 管理者の編集用トークン，または本文 { adminId, pin } を持つリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - 削除するユーザーID．
 * @returns {Promise<Response>} 成功時は { deleted: userId, by: adminId }．
 */
export async function deleteUser(request, env, userId) {
  const auth = await authorizeAdmin(request, env, await readOptionalJson(request));
  if (auth instanceof Response) return auth;
  const target = await env.DB.prepare("SELECT is_admin FROM users WHERE user_id = ?").bind(userId).first();
  if (!target) return fail(404, "ユーザーが存在しません");
  if (target.is_admin === 1) return fail(403, "管理者は削除できません");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM applied_links WHERE user_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM board_history WHERE user_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM boards WHERE user_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM users WHERE user_id = ?").bind(userId),
  ]);
  return json({ deleted: userId, by: auth.adminId });
}
