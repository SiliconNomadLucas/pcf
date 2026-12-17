/** 领域/存储统一错误类型（不依赖 Obsidian，可被 UI 按类型捕获）。 */

export class TaskStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskStoreError';
  }
}

/** 输入非法（空标题、非法日期、非法优先级、超过一层子任务等）。 */
export class TaskValidationError extends TaskStoreError {
  constructor(message: string) {
    super(message);
    this.name = 'TaskValidationError';
  }
}

/** 找不到对应 pfc_id 的任务。 */
export class TaskNotFoundError extends TaskStoreError {
  constructor(public readonly pfcId: string) {
    super(`找不到任务：${pfcId}`);
    this.name = 'TaskNotFoundError';
  }
}

/**
 * 乐观并发冲突：磁盘内容与本次加载/上次提交的内容不一致（被外部修改）。
 * 绝不静默覆盖；调用方应 reload() 或提示用户合并后重试。
 */
export class TaskConflictError extends TaskStoreError {
  constructor(
    public readonly path: string,
    public readonly diskRaw: string | null,
  ) {
    super(`任务文件已被外部修改，已取消写入以避免覆盖：${path}`);
    this.name = 'TaskConflictError';
  }
}

/** 写入失败或写入后回读校验不一致；内存状态保持在上一次成功提交。 */
export class TaskWriteError extends TaskStoreError {
  constructor(
    public readonly path: string,
    public readonly cause?: unknown,
  ) {
    super(`任务文件写入失败（内容未更新）：${path}`);
    this.name = 'TaskWriteError';
  }
}
