// What the model button and its menu say (lib/modelName.ts).
import assert from 'node:assert/strict';
import { levels, modelName } from '../src/lib/modelName.ts';

assert.deepEqual(['opus', 'gpt-5.4', 'gpt-5.4-mini', 'claude-opus-5-6', 'kimi-k2', ''].map(modelName), ['Opus', 'GPT-5.4', 'GPT-5.4-mini', 'claude-opus-5-6', 'kimi-k2', '']);
// The agent names its own level: that one is marked, and there is no second choice that means the same.
assert.deepEqual(levels({ efforts: ['low', 'medium', 'high'], normal: 'medium' }, ''), { all: ['low', 'medium', 'high'], on: 'medium' });
assert.deepEqual(levels({ efforts: ['low', 'medium', 'high'], normal: 'medium' }, 'high').on, 'high');
// It does not: "Automatic" is a choice, and the one in use until you take another.
assert.deepEqual(levels({ efforts: ['low', 'high'] }, ''), { all: ['', 'low', 'high'], on: '' });
assert.deepEqual(levels({ efforts: ['low'], normal: 'gone' }, '').all, ['', 'low']);
assert.deepEqual(levels({ efforts: [] }, ''), { all: [], on: '' });
assert.deepEqual(levels(undefined, 'high').all, []);
