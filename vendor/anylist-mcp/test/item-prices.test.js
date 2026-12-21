import { test } from 'node:test';
import assert from 'node:assert/strict';
import AnyList from '../anylist-js/lib/index.js';
import Item from '../anylist-js/lib/item.js';
import AnyListClient from '../src/anylist-client.js';
import { register } from '../src/tools/shopping.js';
import { createMockServer } from './tools/helpers.js';

const protobuf = new AnyList({ email: 'test', password: 'test', credentialsFile: null }).protobuf;

function fixture() {
  const source = {
    identifier: 'milk-id', listId: 'list-id', name: 'Milk', details: 'Keep notes', checked: true,
    recipeId: 'recipe-id', rawIngredient: '2 cups milk', photoIds: ['photo-id'],
    eventId: 'event-id', productUpc: '01234', categoryMatchId: 'dairy',
    categoryAssignments: [{ identifier: 'assignment', categoryGroupId: 'group', categoryId: 'category' }],
    quantityPb: { rawQuantity: '2 bottles', amount: '2', unit: 'bottles' },
    priceQuantityPb: { rawQuantity: '1', amount: '1' },
    priceQuantityShouldOverrideItemQuantity: true,
    storeIds: ['k', 'a', 'unknown'],
    prices: [
      { amount: 4, storeId: '', details: 'base', date: '2026-12-10' },
      { amount: 3, storeId: 'k', details: 'sale', date: '2026-12-11' },
      { amount: 2.49, storeId: 'a', date: '2026-12-12' },
    ],
  };
  const requests = [];
  let fail = false;
  const transport = {
    async post(path, { body }) {
      if (fail) throw new Error('Network failed');
      assert.equal(path, 'data/shopping-lists/update');
      const buffer = body.getBuffer();
      const data = buffer.subarray(buffer.indexOf('\r\n\r\n') + 4, buffer.lastIndexOf('\r\n--'));
      requests.push(protobuf.PBListOperationList.decode(data).operations);
    },
  };
  const item = new Item(new protobuf.ListItem(source), { client: transport, protobuf, uid: 'user-id' });
  const client = new AnyListClient({ username: 'test', password: 'test', defaultListName: 'Test List' });
  client.targetList = {
    identifier: 'list-id', name: 'Test List', items: [item],
    stores: [{ identifier: 'k', name: 'Kroger' }, { identifier: 'a', name: 'ALDI' }],
    getItemByName: name => name === item.name ? item : undefined,
    findStoreByName(name) { return this.stores.find(store => store.name === name); },
  };
  return { client, item, source, requests, fail: () => { fail = true; } };
}

test('reads every assigned store and native price without treating zero as missing', async () => {
  const { client, item } = fixture();
  await item.setPrice({ amount: 0, storeId: 'k' });
  const [result] = await client.getItems(true, true);
  assert.equal(result.identifier, 'milk-id');
  assert.equal(result.store, 'Kroger');
  assert.deepEqual(result.stores, [
    { identifier: 'k', name: 'Kroger' }, { identifier: 'a', name: 'ALDI' }, { identifier: 'unknown', name: null },
  ]);
  assert.equal(result.prices.find(price => price.storeId === 'k').amount, 0);
  assert.equal(result.prices.find(price => price.storeId === 'k').storeName, 'Kroger');
  assert.equal(result.prices.find(price => price.storeId === null).amount, 4);
  assert.equal(result.note, 'Keep notes');
  assert.equal((await client.getItems(false)).length, 0);
});

test('price updates encode native prices and preserve the rest of the full item', async () => {
  const { client, item, source, requests } = fixture();
  await client.setItemPrice('Milk', 1.99, { storeName: 'Kroger' });
  const op = requests[0][0];
  assert.equal(op.metadata.handlerId, 'update-list-item');
  assert.equal(op.listItemId, 'milk-id');
  assert.equal(op.listId, 'list-id');
  const expected = new protobuf.ListItem(source);
  for (const field of Object.keys(source).filter(field => field !== 'prices')) {
    assert.deepEqual(op.listItem[field], expected[field], `Preserve ${field}`);
  }
  assert.equal(op.listItem.prices.find(price => price.storeId === 'k').amount, 1.99);
  assert.equal(op.listItem.prices.find(price => price.storeId === 'k').details, 'sale');
  assert.equal(op.listItem.prices.find(price => price.storeId === 'k').date, '2026-12-11');
  assert.equal(item.prices.find(price => price.storeId === 'a').amount, 2.49);
  await client.setItemPrice('Milk', null, { storeName: 'Kroger' });
  assert.equal(item.prices.some(price => price.storeId === 'k'), false);
  assert.equal(item.prices.length, 2);
  await client.setItemPrice('Milk', 0, { details: '', date: '2026-12-12' });
  assert.equal(item.prices.find(price => !price.storeId).amount, 0);
  assert.equal(item.prices.find(price => !price.storeId).details, '');
});

test('validates price/store updates before sending and preserves cached prices after failed saves', async () => {
  const { client, item, requests, fail } = fixture();
  for (const amount of [-1, NaN, Infinity, '2', undefined]) {
    await assert.rejects(client.setItemPrice('Milk', amount), /Price must/);
  }
  await assert.rejects(client.setItemPrice('Missing', 2), /not found/);
  await assert.rejects(client.setItemPrice('Milk', 2, { storeName: 'Missing' }), /not found/);
  await assert.rejects(client.setItemPrice('Milk', 2, { date: '2026-02-30' }), /valid YYYY-MM-DD/);
  await assert.rejects(client.setItemStores('Milk', ['Kroger', 'Missing']), /not found/);
  assert.equal(requests.length, 0);
  const original = item.prices;
  fail();
  await assert.rejects(client.setItemPrice('Milk', 2), /Network failed/);
  assert.deepEqual(item.prices, original);
});

test('store updates replace all assignments without changing prices or other item fields', async () => {
  const { client, item, requests } = fixture();
  const original = item.prices;
  await client.setItemStores('Milk', ['Kroger', 'ALDI', 'Kroger']);
  assert.deepEqual(item.storeIds, ['k', 'a']);
  assert.equal(requests[0][0].metadata.handlerId, 'remove-list-item-store-id');
  await client.setItemStore('Milk', 'ALDI');
  assert.deepEqual(item.storeIds, ['a']);
  await client.setItemStores('Milk', []);
  assert.deepEqual(item.storeIds, []);
  assert.deepEqual(item.prices, original);
  assert.equal(item.checked, true);
  assert.equal(item.quantity, '2 bottles');
  assert.equal(item.details, 'Keep notes');
});

test('connect refresh reselects the fetched list and does not continue with a removed list', async () => {
  const { client } = fixture();
  let fetched = false;
  const current = { name: 'Test List', items: [] };
  client.client = {
    async getLists(refresh) { assert.equal(refresh, true); fetched = true; },
    getListByName() { assert.equal(fetched, true); return current; },
    lists: [],
  };
  await client.connect('Test List', { refresh: true });
  assert.equal(client.targetList, current);
  client.client.getListByName = () => undefined;
  await assert.rejects(client.connect('Test List', { refresh: true }), /not found/);
});

test('MCP schemas reject invalid native field inputs rather than silently accepting them', () => {
  const { server } = createMockServer();
  let schema;
  const registerTool = server.registerTool;
  server.registerTool = (name, config, handler) => {
    schema = config.inputSchema;
    return registerTool(name, config, handler);
  };
  register(server, async () => fixture().client);
  assert.equal(schema.price.safeParse(-1).success, false);
  assert.equal(schema.price.safeParse('3.50').success, false);
  assert.equal(schema.price.safeParse(null).success, true);
  assert.equal(schema.price.safeParse(0).success, true);
  assert.equal(schema.store_names.safeParse(['']).success, false);
  assert.equal(schema.store_names.safeParse([]).success, true);
});
