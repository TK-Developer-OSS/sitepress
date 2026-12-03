// clsx / cva の確認ケース。tests/classnames.php が NodePHP で、比較のため本家を Node でも同じものを回す
export function cases(clsx: any, cva: any): string[] {
  const out: string[] = []
  const c = (...a: any[]) => out.push(JSON.stringify(clsx(...a)))
  c(); c(''); c('a'); c('a', 'b'); c('a', '', null, undefined, false, 0, 'b'); c(1, 2); c(0); c(true)
  c({ a: true, b: false, c: 1, d: 0, e: '', f: 'x' }); c(['a', ['b', ['c', { d: true }]]]); c([], {}, [[]])
  c('a', { b: true }, ['c', 0, false, 'd']); c(NaN, 'x'); c({ '': true, ' ': true })
  const v = (f: any, p?: any) => out.push(JSON.stringify(f(p)))
  const plain = cva('base')
  v(plain); v(plain, { class: 'x' }); v(plain, { className: ['y', { z: true }] })
  const nobase = cva(undefined, { variants: { a: { x: 'ax' } } })
  v(nobase); v(nobase, { a: 'x' })
  const btn = cva(['button', 'rounded'], {
    variants: {
      intent: { primary: 'button-primary', secondary: 'button-secondary', danger: ['button-danger', { strong: true }] },
      size: { sm: 'button-small', md: null, lg: 'button-large' },
      disabled: { true: 'is-disabled', false: 'is-enabled' },
      zero: { 0: 'z0', 1: 'z1' },
    },
    compoundVariants: [
      { intent: 'danger', size: 'lg', class: 'danger-lg' },
      { intent: ['primary', 'secondary'], disabled: true, className: 'muted' },
      { size: 'sm', class: 'c1', className: 'c2' },
    ],
    defaultVariants: { intent: 'primary', size: 'md', disabled: false },
  })
  v(btn); v(btn, {}); v(btn, { intent: 'danger' }); v(btn, { intent: 'danger', size: 'lg' })
  v(btn, { intent: 'secondary', disabled: true }); v(btn, { disabled: true }); v(btn, { size: 'sm', class: 'extra' })
  v(btn, { intent: null }); v(btn, { intent: undefined, size: 'lg' }); v(btn, { zero: 0 }); v(btn, { zero: 1 })
  v(btn, { intent: 'nope' as any }); v(btn, { size: null, intent: 'danger' })
  return out
}
