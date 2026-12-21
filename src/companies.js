// The companies a transaction can be assigned to. `key` is the keyboard shortcut.
// If you change a name here, also add a migration in supabase/migrations/ that updates the company check constraint.
export const COMPANIES = [
  { name: 'Kingmaker', key: '1', color: '#2563eb' },
  { name: 'MJW', key: '2', color: '#7c3aed' },
  { name: 'Just Win', key: '3', color: '#059669' },
  { name: 'Rainmaker', key: '4', color: '#d97706' },
  { name: 'Personal', key: '5', color: '#64748b' },
];
