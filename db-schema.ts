// lib/db/schema.ts の表の定義を、Prisma の書式で書き出す(db push のため)。
//   php nodephp/bin/run.php db-schema.ts > schema.nodephp
//   php nodephp/bin/db.php push --schema schema.nodephp --create
import { toPrisma } from './lib/db/schema.ts'

console.log(toPrisma())
