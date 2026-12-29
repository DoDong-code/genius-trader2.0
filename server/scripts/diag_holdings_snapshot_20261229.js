// 只读诊断：对比 portfolio 表（服务端权威）与 user_data.syncMeta 快照
// 仅 SELECT，不写库。用完即删。
const { Client } = require('pg');

async function main() {
  const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await client.connect();

  // 1. 同步账户持仓快照
  const rows = await client.query(`
    SELECT user_id, account_id, source_name, fund_code, shares, cost, amount, updated_at
    FROM portfolio
    WHERE is_synced = 1 AND converted_at IS NULL
    ORDER BY user_id, account_id, fund_code
  `);
  console.log('=== portfolio (synced, active) ===');
  for (const r of rows.rows) {
    console.log(`u${r.user_id} | ${r.account_id} | ${r.source_name} | ${r.fund_code} | shares=${r.shares} | cost=${r.cost} | amount=${r.amount} | updated_at=${r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at}`);
  }

  // 2. user_data 的 syncMeta（funds 快照 + fundsUpdatedAt）
  const ud = await client.query(`SELECT user_id, data, updated_at FROM user_data ORDER BY user_id`);
  for (const r of ud.rows) {
    let state = r.data;
    if (typeof state === 'string') { try { state = JSON.parse(state); } catch (e) { console.log(`u${r.user_id} user_data parse fail`); continue; } }
    console.log(`\n=== u${r.user_id} user_data row updated_at=${r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at} state.updatedAt=${state && state.updatedAt} ===`);
    const meta = (state && state.syncMeta) || {};
    for (const name of Object.keys(meta)) {
      const m = meta[name] || {};
      const funds = Array.isArray(m.funds) ? m.funds : null;
      console.log(`meta[${name}] fundsUpdatedAt=${m.fundsUpdatedAt} funds=${funds ? funds.length + ' 只' : 'null'}`);
      if (funds) {
        for (const f of funds) {
          console.log(`   ${f && f.code} | shares=${f && f.shares} | amount=${f && f.amount} | cost=${f && f.cost}`);
        }
      }
    }
  }
  await client.end();
}

main().catch(e => { console.error('DIAG FAIL:', e.message); process.exit(1); });
