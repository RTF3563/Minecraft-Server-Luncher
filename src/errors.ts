/** 화면에서 번역할 오류 (key는 renderer/i18n.js의 "n." 항목) */
export class AppError extends Error {
  constructor(public key: string, public vars: Record<string, string | number> = {}) {
    super(`${key} ${JSON.stringify(vars)}`);
  }
}
