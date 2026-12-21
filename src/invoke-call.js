import { missingReceipt } from './records.js';

function checkNumbers(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('请输入有效数字。');
  if (value && typeof value === 'object') Object.values(value).forEach(checkNumbers);
}

export async function invokeCall({ type = 'call', id, inputs, raw }, confirmCall) {
  if (type === 'call') checkNumbers(inputs);
  const review = type === 'call' ? await confirmCall(id, inputs) : undefined;
  let response, result;
  try {
    response = await fetch(location.pathname + '/' + type, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, inputs, raw, review }),
    });
    result = await response.json();
  } catch (error) {
    throw review ? missingReceipt() : error;
  }
  if (!response.ok) throw Object.assign(new Error(result.message), result);
  return result;
}
