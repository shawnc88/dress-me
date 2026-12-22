import fs from 'fs';
import path from 'path';
import { expect, it } from 'vitest';

// What the coin store promises has to be what the server credits.
const read = (file: string) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');

it('the coin store shows the amounts the server credits', () => {
  const server = read('server/src/routes/threads.ts');
  const credited = Object.fromEntries(
    [...server.matchAll(/id: '(pack_\d+)',\s+productId: '(\w+)',\s+coins: (\d+)/g)].map((m) => [m[1], [m[2], Number(m[3])]]),
  );
  const shown = Object.fromEntries(
    [...read('client/src/components/payment/BuyCoinsModal.tsx')
      .matchAll(/id: '(pack_\d+)',\s+appleProductId: '(\w+)',\s+threads: (\d+),\s+bonusThreads: (\d+)/g)]
      .map((m) => [m[1], [m[2], Number(m[3]) + Number(m[4])]]),
  );
  expect(Object.keys(credited)).toHaveLength(4);
  expect(shown).toEqual(credited);
  for (const [product, coins] of Object.values(credited)) expect(server).toContain(`${product}: ${coins},`);
});
