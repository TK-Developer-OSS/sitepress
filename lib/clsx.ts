/**
 * clsx の TypeScript 版(NodePHP で動くように書き直したもの)。使い方と結果は clsx 2.1.1 と同じ。
 * 元: https://github.com/lukeed/clsx  MIT License  Copyright (c) Luke Edwards
 *
 *   clsx('a', { b: true, c: false }, ['d', ['e']])  // → 'a b d e'
 *
 * 文字列と数値はそのまま、配列は中をたどり、オブジェクトは値が真のキーを並べる。偽の値は飛ばす。
 */
export type ClassDictionary = Record<string, unknown>
export type ClassValue = ClassArray | ClassDictionary | string | number | bigint | null | boolean | undefined
export type ClassArray = ClassValue[]

function toVal(mix: unknown): string {
  let str = ''
  if (typeof mix === 'string' || typeof mix === 'number') {
    str += mix
  } else if (typeof mix === 'object' && mix !== null) {
    if (Array.isArray(mix)) {
      for (const item of mix) {
        if (item) {
          const y = toVal(item)
          if (y) {
            if (str) str += ' '
            str += y
          }
        }
      }
    } else {
      for (const k in mix as ClassDictionary) {
        if ((mix as ClassDictionary)[k]) {
          if (str) str += ' '
          str += k
        }
      }
    }
  }
  return str
}

export function clsx(...inputs: ClassValue[]): string {
  let str = ''
  for (const input of inputs) {
    if (input) {
      const x = toVal(input)
      if (x) {
        if (str) str += ' '
        str += x
      }
    }
  }
  return str
}

export default clsx
