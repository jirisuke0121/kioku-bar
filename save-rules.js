// 「記録を守る」の決まりごと。ゲーム（入力チェック）とサーバー（保存前の最終チェック）で共有する。
// 名前の決まりは、空中回廊・ナイトラインと同じ（2〜14文字の文字・数字・_・-、NFKC で正規化、英字は大文字）。

// 記録に入れられるお客さん。index.html の MAIN_STORIES の key と同じ並び。
export const STORY_KEYS = ['yaoya', 'kaisha', 'kimono', 'ojisan'];

export const NAME_MESSAGE = '名前は2〜14文字の文字・数字・_・-で入れてください。';
export const PIN_MESSAGE = '合言葉は数字4桁で入れてください。';

const NAME_PATTERN = /^[\p{L}\p{N}_-]{2,14}$/u;

// 受け付ける名前なら正規化した名前を、受け付けない名前なら '' を返す。
export function normalizeName(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim().normalize('NFKC').toUpperCase();
  return NAME_PATTERN.test(value) ? value : '';
}

// 全角数字も受け付けて、半角4桁にそろえる。受け付けないときは ''。
export function normalizePin(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim().normalize('NFKC');
  return /^\d{4}$/.test(value) ? value : '';
}

// アルバム：知っているお客さんだけを、決まった順に重複なく。
export function cleanAlbum(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return STORY_KEYS.filter(k => list.includes(k));
}

// 続きから：次に来るお客さんの番号（0 は最初から）。
export function cleanProg(raw) {
  const v = Number(raw);
  return Number.isInteger(v) && v > 0 && v < STORY_KEYS.length ? v : 0;
}
