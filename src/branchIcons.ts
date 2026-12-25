import { t } from './i18n'
export const branchStyles = {
  classic: t('经典三节点', 'Classic three nodes'),
  fork: t('双向分叉', 'Two-way fork'),
  label: t('斜角标签', 'Angled tag'),
  original: t('原版曲线', 'Original curve')
} as const
export type BranchStyle = keyof typeof branchStyles
export const defaultBranchStyle: BranchStyle = 'classic'
export function isBranchStyle(value: unknown): value is BranchStyle {
  return typeof value === 'string' && Object.hasOwn(branchStyles, value)
}
