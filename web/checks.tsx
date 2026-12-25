import {t} from '../src/i18n'
import {useEffect, useRef, useState} from 'react';
import {Check, CircleAlert, ListChecks, LoaderCircle, WandSparkles} from 'lucide-react';
import type {CheckReport} from '../src/checks';
import type {CommitRequest} from '../src/types';
import {call} from './client';
import './checks.css';

type Options = NonNullable<CommitRequest['options']>;
const toggles = [
  ['message', t('提交标题格式', 'Subject format'), t('示例为 fix(search): 修复空结果，支持作用域和破坏性变更标记', 'Example: fix(search): handle empty results. Scopes and breaking change markers are supported.')],
  ['whitespace', t('行尾空白', 'Trailing whitespace'), t('检查行尾多余的空格和制表符', 'Check for spaces and tabs at the end of lines')],
  ['todo', t('新增 TODO', 'New TODOs'), t('检查新增行中的 TODO 和 FIXME', 'Check added lines for TODO and FIXME')],
  ['diagnostics', t('代码诊断', 'Diagnostics'), t('检查 VS Code 已报告的错误与警告', 'Check for errors and warnings reported by VS Code')],
] as const;

export function CommitChecks({request, busy, canCheck, onOptions, onAction, onError, report}: {
  request: CommitRequest; busy: string; canCheck: boolean; report?: CheckReport;
  onOptions: (options: Options) => void;
  onAction: (action: 'checks' | 'formatSelection') => void;
  onError: (message: string) => void;
}) {
  const {repo, files, options = {}} = request;
  const [hooks, setHooks] = useState<string[]>();
  const [failure, setFailure] = useState('');
  const summary = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    call<string[]>('hooks', {repo}).then(names => {
      if (live) setHooks(names);
    }).catch(reason => { if (live) setFailure(reason.message); });
    return () => { live = false; };
  }, [repo]);
  useEffect(() => {
    if (report) summary.current?.scrollIntoView?.({block: 'nearest'});
  }, [report]);

  return <section className="commit-options" id="commit-options" aria-label={t('提交选项', 'Commit Options')}>
    <label className="author">{t('作者', 'Author')}
      <input value={options.author || ''} disabled={!!busy} type="text" placeholder={t('姓名 <邮箱> · 默认作者', 'Name <email> · Git default')}
        title={t('仅为本次提交指定作者，留空使用 Git 默认行为', 'Set the author for this commit only. Leave blank to use the Git default.')}
        onChange={event => onOptions({...options, author: event.currentTarget.value})}/>
    </label>
    <label title={t('本次提交添加 Signed-off-by 和提交者身份', 'Add a Signed-off-by line with the committer identity')}>
      <input type="checkbox" checked={!!options.signoff} disabled={!!busy}
        onChange={() => onOptions({...options, signoff: !options.signoff})}/>
      {t('添加签署行（Sign-off）', 'Sign off this commit')}
    </label>
    <h4>{t('提交前检查', 'Commit Checks')}</h4>
    <div className="check-toggles">
      {toggles.map(([key, title, hint]) => {
        const checked = options[key] ?? key !== 'message';
        return <label key={key} title={hint}>
          <input type="checkbox" checked={checked} disabled={!!busy}
            onChange={() => onOptions({...options, [key]: !checked})}/>
          {title}
        </label>;
      })}
    </div>
    <div className="hooks">
      <span title={t('由 Git 按事件执行，手动检查不会模拟提交。post-rewrite 适用于修正提交。', 'Git runs hooks on the relevant events, including post-rewrite when amending. Running checks does not simulate a commit.')}>Git Hooks · </span>
      {failure ? <span className="error">{failure}</span> :
        hooks ? hooks.length ? hooks.join(t('、', ', ')) : t('未检测到提交钩子', 'No commit hooks found') : t('读取中…', 'Loading…')}
    </div>
    <div className="check-buttons">
      <button disabled={!canCheck} onClick={() => onAction('checks')} title={t('只检查勾选的新增行和提交消息', 'Check only selected added lines and the commit message')}>
        {busy === 'checks' ? <LoaderCircle className="spin"/> : <ListChecks/>}{t('运行检查', 'Run Checks')}
      </button>
      <button disabled={!canCheck || !files.some(f => !f.hunks)}
        onClick={() => onAction('formatSelection')} title={t('选择一个勾选的完整文件，格式化或整理导入。请核对并保存后重新勾选。', 'Choose a fully selected file to format or organize imports. Review, save and select it again.')}>
        {busy === 'formatSelection' ? <LoaderCircle className="spin"/> : <WandSparkles/>}{t('格式化 / 整理导入…', 'Format / Organize Imports…')}
      </button>
    </div>
    {report && <div className="check-output" ref={summary}>
      <div role="status">
        {report.count ? <CircleAlert/> : <Check/>}
        {t('已检查 {0} 行', report.lines === 1 ? '{0} line checked' : '{0} lines checked', report.lines)}{' · '}
        {report.count ? t('{0} 个问题', report.count === 1 ? '{0} issue' : '{0} issues', report.count) : t('检查通过', 'All checks passed')}
      </div>
      {report.issues.map((issue, index) => {
        const file = files.find(f => f.file.path === issue.path)?.file;
        if (!file) return <div key={index}>{issue.message}</div>;
        return <button key={index} title={issue.message} onClick={() => {
          call('diffChange', {repo, file, line: issue.line}).catch(reason => onError(reason.message));
        }}>
          <bdi>{file.path}:{issue.line}</bdi> {issue.message}
        </button>;
      })}
      {report.count > report.issues.length && <div>{t('仅显示前 {0} 项', 'Showing the first {0} issues', report.issues.length)}</div>}
    </div>}
  </section>;
}
