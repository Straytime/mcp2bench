export function announce(element, message, role = 'status') {
  element.setAttribute('role', role);
  if (element.textContent !== message) element.textContent = message;
}
