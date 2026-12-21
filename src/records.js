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

export function validateInputs({ inputArgs, access }, inputs) {
  if (Object.prototype.toString.call(inputs) !== '[object Object]') throw new Error('请提供参数对象。');
  for (const [name, value] of Object.entries(inputs)) {
    if (!inputArgs?.includes(name)) throw new Error(`未声明输入参数 "${name}"。`);
    if (!access && typeof value !== 'string') throw new Error(`参数 "${name}" 必须是文本。`);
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
