/**
 * class-variance-authority(CVA)の TypeScript 版(NodePHP で動くように書き直したもの)。使い方と結果は 0.7.1 と同じ。
 * 元: https://github.com/joe-bell/cva  Apache License 2.0  Copyright 2022 Joe Bell
 *
 *   const button = cva('button', {
 *     variants: { intent: { primary: 'button-primary', danger: 'button-danger' }, size: { sm: 'button-small' } },
 *     compoundVariants: [{ intent: 'danger', size: 'sm', class: 'x' }],
 *     defaultVariants: { intent: 'primary' },
 *   })
 *   button({ intent: 'danger' })  // → 'button button-danger'
 */
import { clsx, type ClassValue } from './clsx.ts'

export type { ClassValue }
export const cx = clsx

type ConfigSchema = Record<string, Record<string, ClassValue>>
type StringToBoolean<T> = T extends 'true' | 'false' ? boolean : T
type ConfigVariants<T extends ConfigSchema> = { [V in keyof T]?: StringToBoolean<keyof T[V]> | null | undefined }
type ConfigVariantsMulti<T extends ConfigSchema> = { [V in keyof T]?: StringToBoolean<keyof T[V]> | StringToBoolean<keyof T[V]>[] | undefined }
type ClassProp = { class?: ClassValue; className?: ClassValue }

export type Config<T> = T extends ConfigSchema
  ? {
      variants?: T
      defaultVariants?: ConfigVariants<T>
      compoundVariants?: (ConfigVariantsMulti<T> & ClassProp)[]
    }
  : never

export type Props<T> = T extends ConfigSchema ? ConfigVariants<T> & ClassProp : ClassProp

/** cva が返す関数の引数の型(VariantProps<typeof button>) */
export type VariantProps<F extends (...args: any) => any> = Omit<Exclude<Parameters<F>[0], undefined>, 'class' | 'className'>

const falsyToString = (value: unknown): unknown =>
  typeof value === 'boolean' ? `${value}` : value === 0 ? '0' : value

export function cva<T>(base?: ClassValue, config?: Config<T>): (props?: Props<T>) => string {
  return (props?: Props<T>): string => {
    const p = (props ?? {}) as Record<string, unknown> & ClassProp
    if (config?.variants == null) return cx(base, p.class as ClassValue, p.className as ClassValue)

    const variants = config.variants as ConfigSchema
    const defaults = (config.defaultVariants ?? {}) as Record<string, unknown>

    const variantClasses = Object.keys(variants).map(variant => {
      const variantProp = p[variant]
      if (variantProp === null) return null
      const key = (falsyToString(variantProp) || falsyToString(defaults[variant])) as string
      return variants[variant][key]
    })

    const propsWithoutUndefined: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(p)) {
      if (v !== undefined) propsWithoutUndefined[k] = v
    }
    const merged: Record<string, unknown> = { ...defaults, ...propsWithoutUndefined }

    const compoundClasses: ClassValue[] = []
    for (const cv of (config.compoundVariants ?? []) as (Record<string, unknown> & ClassProp)[]) {
      const { class: cvClass, className: cvClassName, ...options } = cv
      const matches = Object.entries(options).every(([k, v]) =>
        Array.isArray(v) ? v.includes(merged[k]) : merged[k] === v,
      )
      if (matches) compoundClasses.push(cvClass, cvClassName)
    }

    return cx(base, variantClasses as ClassValue[], compoundClasses, p.class as ClassValue, p.className as ClassValue)
  }
}

export default cva
