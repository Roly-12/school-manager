-- Kelasi : schéma de la base de données (SQLite)
-- Toutes les données d'un établissement sont rattachées à school_id (multi-établissements).

CREATE TABLE IF NOT EXISTS schools (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  city TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  motto TEXT,
  director_name TEXT,
  receipt_prefix TEXT NOT NULL DEFAULT 'REC',
  receipt_seq INTEGER NOT NULL DEFAULT 0,
  plan TEXT NOT NULL DEFAULT 'essentiel',
  subscription_status TEXT NOT NULL DEFAULT 'essai', -- essai | actif | suspendu
  subscription_ends_at TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  school_id INTEGER REFERENCES schools(id),      -- NULL = super-administrateur de la plateforme
  name TEXT NOT NULL,
  login TEXT UNIQUE NOT NULL,                     -- e-mail ou téléphone
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,                             -- superadmin | directeur | comptable | secretaire | enseignant
  teacher_id INTEGER REFERENCES teachers(id),
  phone TEXT,                                     -- pour la réinitialisation du mot de passe
  totp_secret TEXT,                               -- double authentification (application)
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_last_step INTEGER,                         -- empêche la réutilisation d'un code
  recovery_codes TEXT,                            -- codes de secours (empreintes, JSON)
  active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,                            -- empreinte SHA-256 du jeton du cookie
  user_id INTEGER REFERENCES users(id),
  mfa_user_id INTEGER REFERENCES users(id),       -- mot de passe validé, code 2FA attendu
  guardian_id INTEGER REFERENCES guardians(id),
  csrf TEXT NOT NULL,
  flash TEXT,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS school_years (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  label TEXT NOT NULL,              -- ex : 2026-2027
  start_date TEXT NOT NULL,         -- ex : 2026-09-01
  first_month TEXT NOT NULL,        -- premier mois facturé, ex : 2026-09
  months_count INTEGER NOT NULL DEFAULT 10,
  due_day INTEGER NOT NULL DEFAULT 5, -- jour limite de paiement de chaque mensualité
  is_current INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  gender TEXT,
  phone TEXT,
  email TEXT,
  specialty TEXT,
  hired_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  school_year_id INTEGER NOT NULL REFERENCES school_years(id),
  name TEXT NOT NULL,
  level TEXT,
  capacity INTEGER,
  enrollment_fee INTEGER NOT NULL DEFAULT 0,   -- frais d'inscription (XAF)
  monthly_fee INTEGER NOT NULL DEFAULT 0,      -- mensualité (XAF)
  other_fee INTEGER NOT NULL DEFAULT 0,        -- autres frais (tenue, fournitures...)
  other_fee_label TEXT,
  head_teacher_id INTEGER REFERENCES teachers(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  matricule TEXT NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  gender TEXT,
  birth_date TEXT,
  birth_place TEXT,
  address TEXT,
  previous_school TEXT,
  medical_notes TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (school_id, matricule)
);

CREATE TABLE IF NOT EXISTS guardians (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  name TEXT NOT NULL,
  relation TEXT,                      -- père, mère, tuteur...
  phone TEXT NOT NULL,                -- format international : +242061234567
  phone2 TEXT,
  email TEXT,
  profession TEXT,
  address TEXT,
  channel TEXT NOT NULL DEFAULT 'sms', -- sms | whatsapp | aucun
  pin_hash TEXT,                       -- code d'accès au portail parents
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS student_guardians (
  student_id INTEGER NOT NULL REFERENCES students(id),
  guardian_id INTEGER NOT NULL REFERENCES guardians(id),
  is_primary INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (student_id, guardian_id)
);

CREATE TABLE IF NOT EXISTS enrollments (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  class_id INTEGER NOT NULL REFERENCES classes(id),
  school_year_id INTEGER NOT NULL REFERENCES school_years(id),
  kind TEXT NOT NULL DEFAULT 'inscription',   -- inscription | reinscription
  monthly_discount INTEGER NOT NULL DEFAULT 0, -- réduction sur chaque mensualité
  discount_reason TEXT,
  exempt_enrollment_fee INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'actif',        -- actif | transfere | abandon
  decision TEXT,                               -- admis | redouble | exclu (fin d'année)
  enrolled_at TEXT NOT NULL DEFAULT (date('now')),
  UNIQUE (student_id, school_year_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  enrollment_id INTEGER NOT NULL REFERENCES enrollments(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL,              -- especes | mtn_momo | airtel_money | virement | cheque
  reference TEXT,
  payer_name TEXT,
  payer_phone TEXT,
  paid_at TEXT NOT NULL,
  receipt_no TEXT NOT NULL,
  verify_code TEXT NOT NULL UNIQUE,
  received_by INTEGER REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'valide', -- valide | annule
  cancel_reason TEXT,
  cancelled_by INTEGER REFERENCES users(id),
  cancelled_at TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (school_id, receipt_no)
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  category TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  spent_at TEXT NOT NULL,
  beneficiary TEXT,
  description TEXT,
  recorded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subjects (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  class_id INTEGER NOT NULL REFERENCES classes(id),
  name TEXT NOT NULL,
  coefficient REAL NOT NULL DEFAULT 1,
  teacher_id INTEGER REFERENCES teachers(id)
);

CREATE TABLE IF NOT EXISTS timetable (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  class_id INTEGER NOT NULL REFERENCES classes(id),
  day INTEGER NOT NULL,              -- 1 = lundi ... 6 = samedi
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  subject_id INTEGER REFERENCES subjects(id),
  room TEXT
);

CREATE TABLE IF NOT EXISTS evaluations (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  class_id INTEGER NOT NULL REFERENCES classes(id),
  subject_id INTEGER NOT NULL REFERENCES subjects(id),
  term INTEGER NOT NULL,             -- 1, 2, 3
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'devoir', -- interrogation | devoir | composition
  weight REAL NOT NULL DEFAULT 1,
  max_score REAL NOT NULL DEFAULT 20,
  held_on TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS grades (
  id INTEGER PRIMARY KEY,
  evaluation_id INTEGER NOT NULL REFERENCES evaluations(id),
  enrollment_id INTEGER NOT NULL REFERENCES enrollments(id),
  score REAL,
  absent INTEGER NOT NULL DEFAULT 0,
  UNIQUE (evaluation_id, enrollment_id)
);

CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  enrollment_id INTEGER NOT NULL REFERENCES enrollments(id),
  day TEXT NOT NULL,
  status TEXT NOT NULL,              -- absent | retard
  minutes INTEGER,
  justified INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  notified_at TEXT,
  recorded_by INTEGER REFERENCES users(id),
  UNIQUE (enrollment_id, day)
);

CREATE TABLE IF NOT EXISTS teacher_absences (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  day TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'absent', -- absent | retard
  minutes INTEGER,
  justified INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  recorded_by INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  guardian_id INTEGER REFERENCES guardians(id),
  student_id INTEGER REFERENCES students(id),
  phone TEXT NOT NULL,
  channel TEXT NOT NULL,            -- sms | whatsapp
  kind TEXT NOT NULL,               -- paiement | rappel | absence | reunion | info | acces
  body TEXT NOT NULL,
  status TEXT NOT NULL,             -- envoye | echec | journalise | a_envoyer
  error TEXT,
  sent_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subscription_payments (
  id INTEGER PRIMARY KEY,
  school_id INTEGER NOT NULL REFERENCES schools(id),
  plan TEXT NOT NULL,
  months INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  method TEXT,
  reference TEXT,
  paid_at TEXT NOT NULL DEFAULT (date('now')),
  new_end TEXT NOT NULL,
  recorded_by INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  school_id INTEGER,
  user_id INTEGER,
  action TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS throttle (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  locked_until INTEGER
);

CREATE TABLE IF NOT EXISTS auth_codes (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL,             -- reset
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_enr_class ON enrollments(class_id);
CREATE INDEX IF NOT EXISTS idx_enr_school_year ON enrollments(school_id, school_year_id);
CREATE INDEX IF NOT EXISTS idx_pay_enr ON payments(enrollment_id);
CREATE INDEX IF NOT EXISTS idx_pay_school_date ON payments(school_id, paid_at);
CREATE INDEX IF NOT EXISTS idx_att_school_day ON attendance(school_id, day);
CREATE INDEX IF NOT EXISTS idx_msg_school ON messages(school_id, created_at);
CREATE INDEX IF NOT EXISTS idx_guardian_phone ON guardians(phone);
CREATE INDEX IF NOT EXISTS idx_grades_enr ON grades(enrollment_id);
