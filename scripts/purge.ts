import { purgeExpiredPii } from "../src/server/purge";
purgeExpiredPii().then((n) => { console.log(`purged ${n} student names`); process.exit(0); }).catch((e) => { console.error(e); process.exit(1); });
