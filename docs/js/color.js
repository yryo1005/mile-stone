/**
 * ボックスの色の計算．
 * 列ごとに色相を黄金角（137.5°）ずつずらし，隣接する列が異なる色になるようにする．
 * 同じ列のボックスは同じ色相とし，タスクは濃く，マイルストーンは淡く，マイルストーン同士は明度を交互に変える．
 */

/** 先頭の列の色相（緑）． */
const BASE_HUE = 96;
/** 黄金角． */
const GOLDEN_ANGLE = 137.5;

/**
 * 列の表示上の位置から色相を求める．
 *
 * @param {number} column - 列の表示上の位置（0始まり）．
 * @returns {number} 色相（0以上360未満の度数）．
 */
export function columnHue(column) {
  return (BASE_HUE + GOLDEN_ANGLE * column) % 360;
}

/**
 * タスクボックスの背景色を求める．
 *
 * @param {number} column - 列の表示上の位置（0始まり）．
 * @param {boolean} done - タスクが完了しているか．
 * @returns {string} CSSの色（hsl表記）．
 */
export function taskColor(column, done) {
  const h = columnHue(column).toFixed(1);
  return done ? `hsl(${h} 14% 82%)` : `hsl(${h} 48% 70%)`;
}

/**
 * マイルストーンボックスの背景色を求める．
 *
 * @param {number} column - 列の表示上の位置（0始まり）．
 * @param {number} row - 列の中でのマイルストーンの表示上の位置（0始まり）．
 * @param {boolean} done - マイルストーンが完了しているか．
 * @returns {string} CSSの色（hsl表記）．
 */
export function milestoneColor(column, row, done) {
  const h = columnHue(column).toFixed(1);
  if (done) return `hsl(${h} 25% 96.5%)`;
  return row % 2 === 0 ? `hsl(${h} 45% 88%)` : `hsl(${h} 45% 93%)`;
}
