export function authorizationPage(value: string): URL {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Invalid sign-in page");
  }
  return url;
}

export function pastedCallback(value: string, protocol = "http:"): URL {
  const text = value.trim();
  return authorizationPage(/^[a-z][a-z\d+.-]*:\/\//iu.test(text) ? text : `${protocol}//${text}`);
}
