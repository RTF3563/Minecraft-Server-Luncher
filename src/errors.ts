/** 화면에서 번역할 원인·해결 (key는 renderer/i18n.js의 "c." 항목) */
export interface Cause {
  key: string;
  vars?: Record<string, string | number>;
}

/** 화면에서 번역할 오류 (key는 renderer/i18n.js의 "n." 항목) */
export class AppError extends Error {
  constructor(public key: string, public vars: Record<string, string | number> = {}, public hint?: Cause) {
    super(`${key} ${JSON.stringify(vars)}`);
  }
}
