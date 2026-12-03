import { clsx } from '../lib/clsx.ts'
import { cva } from '../lib/cva.ts'
import { cases } from './classnames.cases.ts'
for (const line of cases(clsx, cva)) console.log(line)
