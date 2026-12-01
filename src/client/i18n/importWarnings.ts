import type { ImportWarning } from '../../shared/index.js';
import { formatList, t } from './index.js';

function joinValues(values: string[] | undefined): string | null {
  if (!values || values.length === 0) return null;
  return formatList(values);
}

function warningBody(w: ImportWarning): string {
  const count = w.count ?? w.values?.length ?? 1;
  const values = joinValues(w.values);

  switch (w.code) {
    case 'sheet_missing':
      return t('importWarn.sheet_missing');
    case 'no_country_column':
      return t('importWarn.no_country_column');
    case 'vacation_label':
      return values
        ? t('importWarn.vacation_label', { count, values })
        : t('importWarn.vacation_labelNoValues', { count });
    case 'person_without_team':
      return t('importWarn.person_without_team', { count });
    case 'duplicate_person':
      return values
        ? t('importWarn.duplicate_person', { values })
        : t('importWarn.duplicate_personNoValues');
    case 'person_without_role':
      return t('importWarn.person_without_role', { count });
    case 'min_devs_defaulted':
      return t('importWarn.min_devs_defaulted');
    case 'no_role_floors':
      return t('importWarn.no_role_floors');
    case 'unknown_deploy_status':
      return values
        ? t('importWarn.unknown_deploy_status', { count, values })
        : t('importWarn.unknown_deploy_statusNoValues', { count });
    case 'duplicate_deploy_date':
      return values
        ? t('importWarn.duplicate_deploy_date', { values })
        : t('importWarn.duplicate_deploy_dateNoValues');
    case 'lead_person_not_found':
      return values
        ? t('importWarn.lead_person_not_found', { values })
        : t('importWarn.lead_person_not_foundNoValues');
    case 'unparseable_date':
      return t('importWarn.unparseable_date', { count });
    case 'date_cell_inferred':
      return values
        ? t('importWarn.date_cell_inferred', { values })
        : t('importWarn.date_cell_inferredNoValues');
    case 'target_content_without_period':
      return t('importWarn.target_content_without_period', { count });
    case 'target_content_represented_elsewhere':
      return t('importWarn.target_content_represented_elsewhere', { count });
    case 'ignored_cells':
      return t('importWarn.ignored_cells', { count });
  }
}

export function describeImportWarning(w: ImportWarning): string {
  const text = warningBody(w);
  if (w.sheet && w.row !== undefined) {
    return t('importPanel.warningLocationRow', { sheet: w.sheet, row: String(w.row), text });
  }
  if (w.sheet) {
    return t('importPanel.warningLocationSheet', { sheet: w.sheet, text });
  }
  return text;
}
