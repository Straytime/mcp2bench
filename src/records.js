export function webUrl(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
}

export function readPointer(value, path) {
  if (path === '') return value;
  return path.slice(1).split('/').reduce((current, segment) => {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    return current !== null && typeof current === 'object' && Object.hasOwn(current, key)
      ? current[key]
      : undefined;
  }, value);
}

export function visibleRows(rows, filters) {
  return rows.filter(row => filters.every(({ value }, index) => !value || row.filterValues[index] === value));
}

export function inputNames({ inputArgs = [] }) {
  return Array.isArray(inputArgs) ? inputArgs : Object.keys(inputArgs);
}

function validateInputs(binding, inputs) {
  const names = inputNames(binding);
  if (Object.prototype.toString.call(inputs) !== '[object Object]') throw new Error('请提供参数对象。');
  for (const [name, value] of Object.entries(inputs)) {
    if (!names.includes(name)) throw new Error(`未声明输入参数 "${name}"。`);
    if (!binding.access && typeof value !== 'string') throw new Error(`参数 "${name}" 必须是文本。`);
  }
}

export function missingReceipt() {
  return Object.assign(new Error('未收到工具回执。请先到源系统核对，再决定是否重试。'), { code: 'no-reply' });
}

export function reviewCall(binding, inputs) {
  validateInputs(binding, inputs);
  for (const name of inputNames(binding)) {
    if (!Object.hasOwn(inputs, name)) throw new Error(`缺少输入参数 "${name}"。`);
  }
  if (binding.access === 'write') {
    const { source, tool, args } = binding;
    return { source, tool, args: { ...args, ...inputs } };
  }
}

export function reviewAction(action, { key, record }, inputs = {}) {
  validateInputs(action, inputs);
  const { id, label, source, tool } = action;
  const review = { id, label, source, tool, key, args: actionArgs(action, record) };
  return { review, args: { ...review.args, ...inputs } };
}

function actionArgs(action, record) {
  const fields = Object.entries(action.rowArgs).map(([argument, path]) => {
    const value = readPointer(record, path);
    if (value === undefined) {
      throw new Error(`Action "${action.label}" needs a field at "${path}" for argument "${argument}".`);
    }
    return [argument, value];
  });
  return { ...action.args, ...Object.fromEntries(fields) };
}
