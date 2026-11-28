/** 搜索执行结果，用于区分成功、可展示错误与被较新请求取消。 */
export type SearchExecutionResult =
  | { status: 'success' }
  | { status: 'error'; errorText: string }
  | { status: 'cancelled' };
