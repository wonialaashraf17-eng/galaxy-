// Overview dashboard, global search, analytics and system health.
// Every section is returned only to administrators allowed to see it.
const express = require("express");
const core = require("./core");

const { db, can } = core;
const router = express.Router();
const RANGES = [1, 7, 30, 90];
const safe = (promise, fallback) => promise.catch((error) => {
  console.error("Overview query failed:", error.message);
  return fallback;
});
const one = (result) => result?.rows?.[0] || {};

// "Active user": a distinct account that signed in, posted a video, liked,
// commented or sent a chat message during the period.
const ACTIVE_USERS_SQL = `
  SELECT COUNT(DISTINCT user_id)::int AS n FROM (
    SELECT user_id FROM sessions WHERE created_at > NOW() - $1::interval
    UNION ALL SELECT user_id FROM videos WHERE created_at > NOW() - $1::interval
    UNION ALL SELECT user_id FROM video_likes WHERE created_at > NOW() - $1::interval
    UNION ALL SELECT user_id FROM video_comments WHERE created_at > NOW() - $1::interval
    UNION ALL SELECT sender_id FROM messages WHERE created_at > NOW() - $1::interval
  ) a`;

async function health() {
  const started = Date.now();
  try {
    await db.query("SELECT 1");
    return { api: "up", database: "up", databaseLatencyMs: Date.now() - started, uptimeSeconds: Math.round(process.uptime()) };
  } catch {
    return { api: "up", database: "down", databaseLatencyMs: null, uptimeSeconds: Math.round(process.uptime()) };
  }
}

function dailySeries(table, days, extra = "") {
  return db.query(
    `SELECT d::date AS date, COALESCE(c.n, 0)::int AS total
     FROM generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day') d
     LEFT JOIN (SELECT created_at::date AS activity_date, COUNT(*) AS n FROM ${table}
                WHERE created_at >= CURRENT_DATE - ($1::int - 1) ${extra} GROUP BY 1) c ON c.activity_date = d::date
     ORDER BY d`,
    [days]
  );
}

router.get("/overview", core.requirePermission("overview.read"), core.asyncRoute(async (req, res) => {
  const days = RANGES.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const period = `${days} days`;
  const admin = req.admin;
  const out = { range: days, generatedAt: new Date().toISOString(), definitions: {
    activeUsers: "Distinct accounts that signed in, posted, liked, commented or sent a message in the period.",
    revenue: "Successful Mobile Money payments plus paid card boosts, grouped by currency."
  } };
  const jobs = [];

  if (can(admin, "users.read")) jobs.push((async () => {
    const [totals, dau, mau, periodActive, restricted, series] = await Promise.all([
      safe(db.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::int AS new_today,
                COUNT(*) FILTER (WHERE created_at > NOW() - $1::interval)::int AS new_in_period,
                COUNT(*) FILTER (WHERE is_verified)::int AS verified,
                COUNT(*) FILTER (WHERE NOT is_active)::int AS suspended
         FROM users`, [period]), null),
      safe(db.query(ACTIVE_USERS_SQL, ["1 day"]), null),
      safe(db.query(ACTIVE_USERS_SQL, ["30 days"]), null),
      safe(db.query(ACTIVE_USERS_SQL, [period]), null),
      safe(db.query(
        `SELECT COUNT(DISTINCT user_id)::int AS n FROM user_enforcements
         WHERE action_type = 'restriction' AND lifted_at IS NULL AND (ends_at IS NULL OR ends_at > NOW())`), null),
      safe(dailySeries("users", days), { rows: [] })
    ]);
    out.users = {
      ...one(totals),
      dailyActive: one(dau).n ?? null,
      monthlyActive: one(mau).n ?? null,
      activeInPeriod: one(periodActive).n ?? null,
      restricted: one(restricted).n ?? 0
    };
    out.userGrowth = series.rows;
  })());

  if (can(admin, "videos.read")) jobs.push((async () => {
    const [totals, reported, series] = await Promise.all([
      safe(db.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::int AS uploaded_today,
                COUNT(*) FILTER (WHERE created_at > NOW() - $1::interval)::int AS uploaded_in_period,
                COUNT(*) FILTER (WHERE moderation_status = 'removed')::int AS removed,
                COUNT(*) FILTER (WHERE moderation_status = 'restricted')::int AS restricted
         FROM videos`, [period]), null),
      safe(db.query(
        `SELECT COUNT(DISTINCT target_id)::int AS reported,
                COUNT(DISTINCT target_id) FILTER (WHERE status IN ('open','reviewing','awaiting_info','escalated'))::int AS awaiting_review
         FROM user_reports WHERE target_type = 'video'`), null),
      safe(dailySeries("videos", days), { rows: [] })
    ]);
    out.videos = { ...one(totals), ...one(reported), views: null, viewsNote: "Video views aren't tracked yet." };
    out.videoGrowth = series.rows;
  })());

  if (can(admin, "businesses.read")) jobs.push((async () => {
    const totals = await safe(db.query(
      `SELECT COUNT(*)::int AS registered,
              COUNT(*) FILTER (WHERE is_verified)::int AS verified,
              COUNT(*) FILTER (WHERE is_listed)::int AS listed,
              COUNT(*) FILTER (WHERE NOT is_listed)::int AS unlisted,
              COUNT(*) FILTER (WHERE status <> 'active')::int AS restricted_or_suspended,
              (SELECT COUNT(*) FROM business_verification_requests WHERE status IN ('pending','in_review','needs_info'))::int AS verification_open
       FROM business_profiles`), null);
    out.businesses = one(totals);
  })());

  if (can(admin, "finance.read")) jobs.push((async () => {
    const [revenue, pending, failed] = await Promise.all([
      safe(db.query(
        `SELECT currency,
                SUM(amount)::float AS total,
                SUM(amount) FILTER (WHERE created_at >= CURRENT_DATE)::float AS today,
                SUM(amount) FILTER (WHERE created_at >= date_trunc('month', NOW()))::float AS this_month,
                SUM(amount) FILTER (WHERE created_at > NOW() - $1::interval)::float AS in_period
         FROM (
           SELECT UPPER(currency) AS currency, amount, created_at FROM mobile_money_payments WHERE status = 'successful'
           UNION ALL
           SELECT UPPER(currency), amount_cents / 100.0, created_at FROM business_boosts
           WHERE checkout_session_id IS NOT NULL AND status IN ('active', 'expired')
         ) p GROUP BY currency ORDER BY currency`, [period]), { rows: [] }),
      safe(db.query(
        `SELECT (SELECT COUNT(*) FROM mobile_money_payments WHERE status = 'pending')::int
              + (SELECT COUNT(*) FROM business_boosts WHERE status = 'pending' AND created_at > NOW() - INTERVAL '1 day')::int AS n`), null),
      safe(db.query(
        `SELECT (SELECT COUNT(*) FROM mobile_money_payments WHERE status IN ('failed','cancelled') AND created_at > NOW() - $1::interval)::int
              + (SELECT COUNT(*) FROM business_boosts WHERE status = 'payment_failed' AND created_at > NOW() - $1::interval)::int AS n`, [period]), null)
    ]);
    out.finance = { revenueByCurrency: revenue.rows, pendingPayments: one(pending).n ?? null, failedInPeriod: one(failed).n ?? null };
  })());

  if (can(admin, "moderation.read")) jobs.push((async () => {
    const [counts, recent, series] = await Promise.all([
      safe(db.query(
        `SELECT COUNT(*) FILTER (WHERE status IN ('open','reviewing','awaiting_info','escalated'))::int AS open,
                COUNT(*) FILTER (WHERE status = 'open')::int AS new,
                COUNT(*) FILTER (WHERE status = 'escalated')::int AS escalated,
                COUNT(*) FILTER (WHERE status IN ('open','reviewing','awaiting_info','escalated') AND assigned_to IS NULL)::int AS unassigned,
                COUNT(*) FILTER (WHERE status IN ('open','reviewing','awaiting_info','escalated') AND priority IN ('high','urgent'))::int AS high_priority
         FROM user_reports`), null),
      safe(db.query(
        `SELECT m.action, m.target_type, m.target_id, m.reason, m.created_at, a.display_name AS actor
         FROM moderation_actions m LEFT JOIN admin_accounts a ON a.id = m.actor_id
         ORDER BY m.created_at DESC LIMIT 8`), { rows: [] }),
      safe(dailySeries("user_reports", days), { rows: [] })
    ]);
    out.moderation = { ...one(counts), appealsPending: null, appealsNote: "Appeals arrive in phase 2." };
    out.recentModeration = recent.rows;
    out.reportTrend = series.rows;
  })());

  if (can(admin, "security.read")) jobs.push((async () => {
    const [logins, recent] = await Promise.all([
      safe(db.query(
        `SELECT COUNT(*) FILTER (WHERE outcome IN ('bad_password','two_factor_failed'))::int AS failed_24h,
                COUNT(*) FILTER (WHERE outcome = 'locked')::int AS lockouts_24h
         FROM admin_login_events WHERE created_at > NOW() - INTERVAL '24 hours'`), null),
      safe(db.query(
        `SELECT l.action, l.target_type, l.target_id, l.outcome, l.created_at, a.display_name AS actor
         FROM admin_audit_logs l LEFT JOIN admin_accounts a ON a.id = l.admin_id
         ORDER BY l.created_at DESC LIMIT 8`), { rows: [] })
    ]);
    out.security = one(logins);
    out.recentAudit = recent.rows;
  })());

  jobs.push(health().then((value) => { out.system = value; }));
  await Promise.all(jobs);
  res.set("Cache-Control", "no-store");
  return res.json(out);
}));

router.get("/monitoring/health", core.requirePermission("monitoring.read"), core.asyncRoute(async (_req, res) => {
  const memory = process.memoryUsage();
  const errorStats = await db.query("SELECT COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS errors24h, COUNT(*) FILTER (WHERE status_code >= 500 AND created_at > NOW() - INTERVAL '24 hours')::int AS serverErrors24h FROM system_error_logs").catch(() => ({ rows: [{ errors24h: null, serverErrors24h: null }] }));
  return res.json({
    ...(await health()),
    errors: errorStats.rows[0],
    node: process.version,
    memoryMb: { rss: Math.round(memory.rss / 1048576), heapUsed: Math.round(memory.heapUsed / 1048576) },
    pool: { total: db.totalCount, idle: db.idleCount, waiting: db.waitingCount }
  });
}));

// Global search across the record types this administrator may see.
router.get("/search", core.requirePermission("overview.read"), core.asyncRoute(async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 100);
  if (q.length < 2) return res.json({ q, results: [] });
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const isId = core.isUuid(q);
  const admin = req.admin;
  const results = [];
  const tasks = [];
  if (can(admin, "users.read")) tasks.push(db.query(
    `SELECT id, username, display_name, email, is_active FROM users
     WHERE id::text = $1 OR username ILIKE $2 OR display_name ILIKE $2 ${can(admin, "users.pii.read") ? "OR email ILIKE $2" : "OR LOWER(email) = LOWER($1)"}
     ORDER BY (username ILIKE $1) DESC, created_at DESC LIMIT 6`, [q, like]
  ).then((r) => r.rows.forEach((u) => results.push({
    type: "user", id: u.id, title: `@${u.username}`, subtitle: `${u.display_name} · ${can(admin, "users.pii.read") ? u.email : core.maskEmail(u.email)}${u.is_active ? "" : " · suspended"}`
  }))));
  if (can(admin, "videos.read")) tasks.push(db.query(
    `SELECT v.id, v.caption, v.moderation_status, u.username FROM videos v JOIN users u ON u.id = v.user_id
     WHERE v.id::text = $1 OR v.caption ILIKE $2 ORDER BY v.created_at DESC LIMIT 6`, [q, like]
  ).then((r) => r.rows.forEach((v) => results.push({
    type: "video", id: v.id, title: v.caption || "(no caption)", subtitle: `@${v.username} · ${v.moderation_status}`
  }))));
  if (can(admin, "moderation.read") && isId) tasks.push(db.query(
    "SELECT id, target_type, reason, status FROM user_reports WHERE id = $1", [q]
  ).then((r) => r.rows.forEach((x) => results.push({ type: "report", id: x.id, title: `Report on ${x.target_type}`, subtitle: `${x.reason} · ${x.status}` }))));
  if (can(admin, "businesses.read")) tasks.push(db.query(
    `SELECT user_id AS id, name, city, country FROM business_profiles
     WHERE user_id::text = $1 OR name ILIKE $2 ORDER BY updated_at DESC LIMIT 5`, [q, like]
  ).then((r) => r.rows.forEach((b) => results.push({ type: "business", id: b.id, title: b.name, subtitle: [b.city, b.country].filter(Boolean).join(", ") }))).catch(() => {}));
  if (can(admin, "finance.read")) tasks.push(db.query(
    `SELECT id, tx_ref, amount, currency, status FROM mobile_money_payments
     WHERE tx_ref = $1 OR provider_tx_id = $1 OR id::text = $1 LIMIT 5`, [q]
  ).then((r) => r.rows.forEach((t) => results.push({ type: "transaction", id: t.id, title: t.tx_ref, subtitle: `${t.amount} ${t.currency} · ${t.status}` }))).catch(() => {}));
  if (can(admin, "admins.read")) tasks.push(db.query(
    "SELECT id, display_name, email FROM admin_accounts WHERE id::text = $1 OR display_name ILIKE $2 OR email ILIKE $2 LIMIT 4", [q, like]
  ).then((r) => r.rows.forEach((a) => results.push({ type: "admin", id: a.id, title: a.display_name, subtitle: a.email }))));
  await Promise.all(tasks);
  return res.json({ q, results });
}));

router.get("/monitoring/errors", core.requirePermission("monitoring.read"), core.asyncRoute(async (req, res) => {
  const { page, limit, offset } = core.pageParams(req.query, { defaultLimit: 25, maxLimit: 100 });
  const [summary, rows, count] = await Promise.all([
    db.query("SELECT COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS last_24h, COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS last_hour, COUNT(*) FILTER (WHERE status_code >= 500 AND created_at > NOW() - INTERVAL '24 hours')::int AS server_errors_24h FROM system_error_logs"),
    db.query("SELECT id, request_id, method, route, status_code, message, duration_ms, created_at FROM system_error_logs ORDER BY created_at DESC LIMIT $1 OFFSET $2", [limit, offset]),
    db.query("SELECT COUNT(*)::int AS total FROM system_error_logs")
  ]);
  res.set("Cache-Control", "no-store");
  return res.json({ summary: summary.rows[0], errors: rows.rows, pagination: core.pagination(page, limit, count.rows[0].total) });
}));

// Analytics Centre: aggregate-only reporting with bounded date ranges.
router.get("/analytics", core.requirePermission("analytics.read"), core.asyncRoute(async (req, res) => {
  const days = [7, 30, 90, 365].includes(Number(req.query.activity_dates)) ? Number(req.query.activity_dates) : 30;
  const interval = `${days} days`;
  const [users, videos, likes, comments, messages, active, returning, registrations, engagement, dailyActive, retention, geography, topContent] = await Promise.all([
    db.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_active)::int AS active FROM users"),
    db.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE created_at >= NOW() - $1::interval)::int AS in_period FROM videos WHERE moderation_status <> 'removed'", [interval]),
    db.query("SELECT COUNT(*)::int AS total FROM video_likes WHERE created_at >= NOW() - $1::interval", [interval]),
    db.query("SELECT COUNT(*)::int AS total FROM video_comments WHERE created_at >= NOW() - $1::interval", [interval]),
    db.query("SELECT COUNT(*)::int AS total FROM messages WHERE created_at >= NOW() - $1::interval", [interval]),
    db.query(`SELECT COUNT(DISTINCT user_id)::int AS total FROM (
      SELECT user_id FROM sessions WHERE created_at >= NOW() - $1::interval
      UNION ALL SELECT user_id FROM videos WHERE created_at >= NOW() - $1::interval
      UNION ALL SELECT user_id FROM video_likes WHERE created_at >= NOW() - $1::interval
      UNION ALL SELECT user_id FROM video_comments WHERE created_at >= NOW() - $1::interval
      UNION ALL SELECT sender_id AS user_id FROM messages WHERE created_at >= NOW() - $1::interval
    ) activity`, [interval]),
    db.query(`SELECT COUNT(DISTINCT activity.user_id)::int AS total FROM (
      SELECT user_id FROM sessions WHERE created_at >= NOW() - $1::interval
      UNION ALL SELECT user_id FROM videos WHERE created_at >= NOW() - $1::interval
      UNION ALL SELECT user_id FROM video_likes WHERE created_at >= NOW() - $1::interval
      UNION ALL SELECT user_id FROM video_comments WHERE created_at >= NOW() - $1::interval
      UNION ALL SELECT sender_id AS user_id FROM messages WHERE created_at >= NOW() - $1::interval
    ) activity JOIN users u ON u.id = activity.user_id WHERE u.created_at < NOW() - $1::interval`, [interval]),
    db.query(`SELECT d::date AS date, COALESCE(c.total, 0)::int AS total
      FROM generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day') d
      LEFT JOIN (SELECT created_at::date AS activity_date, COUNT(*) AS total FROM users
        WHERE created_at >= CURRENT_DATE - ($1::int - 1) GROUP BY 1) c ON c.activity_date = d::date
      ORDER BY d`, [days]),
    db.query(`SELECT d::date AS date,
        COALESCE(l.total, 0)::int AS likes,
        COALESCE(c.total, 0)::int AS comments,
        COALESCE(m.total, 0)::int AS messages,
        COALESCE(v.total, 0)::int AS videos
      FROM generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day') d
      LEFT JOIN (SELECT created_at::date AS activity_date, COUNT(*) total FROM video_likes WHERE created_at >= CURRENT_DATE - ($1::int - 1) GROUP BY 1) l ON l.activity_date = d::date
      LEFT JOIN (SELECT created_at::date AS activity_date, COUNT(*) total FROM video_comments WHERE created_at >= CURRENT_DATE - ($1::int - 1) GROUP BY 1) c ON c.activity_date = d::date
      LEFT JOIN (SELECT created_at::date AS activity_date, COUNT(*) total FROM messages WHERE created_at >= CURRENT_DATE - ($1::int - 1) GROUP BY 1) m ON m.activity_date = d::date
      LEFT JOIN (SELECT created_at::date AS activity_date, COUNT(*) total FROM videos WHERE created_at >= CURRENT_DATE - ($1::int - 1) AND moderation_status <> 'removed' GROUP BY 1) v ON v.activity_date = d::date
      ORDER BY d`, [days]),
    db.query(`SELECT d::date AS date, COUNT(DISTINCT a.user_id)::int AS total
      FROM generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day') d
      LEFT JOIN (
        SELECT created_at::date AS activity_date, user_id FROM sessions WHERE created_at >= CURRENT_DATE - ($1::int - 1)
        UNION ALL SELECT created_at::date, user_id FROM videos WHERE created_at >= CURRENT_DATE - ($1::int - 1)
        UNION ALL SELECT created_at::date, user_id FROM video_likes WHERE created_at >= CURRENT_DATE - ($1::int - 1)
        UNION ALL SELECT created_at::date, user_id FROM video_comments WHERE created_at >= CURRENT_DATE - ($1::int - 1)
        UNION ALL SELECT created_at::date, sender_id FROM messages WHERE created_at >= CURRENT_DATE - ($1::int - 1)
      ) a ON a.activity_date = d::date GROUP BY d ORDER BY d`, [days]),
    db.query(`WITH cohort_users AS (
        SELECT id, date_trunc('week', created_at)::date AS cohort_week, created_at AS signed_up_at
        FROM users WHERE created_at >= NOW() - INTERVAL '120 days'
      ), activity AS (
        SELECT user_id, created_at FROM sessions WHERE created_at >= NOW() - INTERVAL '150 days'
        UNION ALL SELECT user_id, created_at FROM videos WHERE created_at >= NOW() - INTERVAL '150 days'
        UNION ALL SELECT user_id, created_at FROM video_likes WHERE created_at >= NOW() - INTERVAL '150 days'
        UNION ALL SELECT user_id, created_at FROM video_comments WHERE created_at >= NOW() - INTERVAL '150 days'
        UNION ALL SELECT sender_id AS user_id, created_at FROM messages WHERE created_at >= NOW() - INTERVAL '150 days'
      )
      SELECT cohort_week, COUNT(DISTINCT cu.id)::int AS cohort_size,
        CASE WHEN MIN(NOW() - signed_up_at) >= INTERVAL '1 day'
          THEN ROUND(100.0 * COUNT(DISTINCT cu.id) FILTER (WHERE a.created_at >= cu.signed_up_at + INTERVAL '1 day' AND a.created_at < cu.signed_up_at + INTERVAL '2 days') / NULLIF(COUNT(DISTINCT cu.id),0),1) END AS day1,
        CASE WHEN MIN(NOW() - signed_up_at) >= INTERVAL '7 days'
          THEN ROUND(100.0 * COUNT(DISTINCT cu.id) FILTER (WHERE a.created_at >= cu.signed_up_at + INTERVAL '7 days' AND a.created_at < cu.signed_up_at + INTERVAL '8 days') / NULLIF(COUNT(DISTINCT cu.id),0),1) END AS day7,
        CASE WHEN MIN(NOW() - signed_up_at) >= INTERVAL '30 days'
          THEN ROUND(100.0 * COUNT(DISTINCT cu.id) FILTER (WHERE a.created_at >= cu.signed_up_at + INTERVAL '30 days' AND a.created_at < cu.signed_up_at + INTERVAL '31 days') / NULLIF(COUNT(DISTINCT cu.id),0),1) END AS day30
      FROM cohort_users cu LEFT JOIN activity a ON a.user_id = cu.id
      GROUP BY cohort_week ORDER BY cohort_week DESC LIMIT 16`),
    db.query(`SELECT COALESCE(NULLIF(BTRIM(bp.country),''),'Unknown') AS country,
        COUNT(DISTINCT bp.user_id)::int AS businesses, COUNT(be.id)::int AS events,
        COUNT(DISTINCT be.viewer_id)::int AS unique_viewers
      FROM business_profiles bp LEFT JOIN business_events be
        ON be.business_id = bp.user_id AND be.created_at >= NOW() - $1::interval
      GROUP BY 1 ORDER BY businesses DESC, events DESC LIMIT 20`, [interval]),
    db.query(`SELECT v.id, LEFT(COALESCE(v.caption,''),120) AS caption, u.username,
        COUNT(DISTINCT l.user_id)::int AS likes, COUNT(DISTINCT c.id)::int AS comments
      FROM videos v JOIN users u ON u.id = v.user_id
      LEFT JOIN video_likes l ON l.video_id = v.id AND l.created_at >= NOW() - $1::interval
      LEFT JOIN video_comments c ON c.video_id = v.id AND c.created_at >= NOW() - $1::interval
      WHERE v.created_at >= NOW() - $1::interval AND v.moderation_status <> 'removed'
      GROUP BY v.id, u.username ORDER BY (COUNT(DISTINCT l.user_id)+COUNT(DISTINCT c.id)) DESC
      LIMIT 10`, [interval])
  ]);
  const activeCount = Number(active.rows[0]?.total || 0);
  const returningCount = Number(returning.rows[0]?.total || 0);
  res.set("Cache-Control", "no-store");
  return res.json({
    success: true, range: days, generatedAt: new Date().toISOString(),
    summary: {
      totalUsers: Number(users.rows[0]?.total || 0),
      activeAccounts: Number(users.rows[0]?.active || 0),
      newUsers: registrations.rows.reduce((sum, row) => sum + Number(row.total || 0), 0),
      activeUsers: activeCount,
      returningUsers: returningCount,
      returningShare: activeCount ? Math.round(returningCount / activeCount * 1000) / 10 : 0,
      totalVideos: Number(videos.rows[0]?.total || 0),
      videosInPeriod: Number(videos.rows[0]?.in_period || 0),
      likes: Number(likes.rows[0]?.total || 0),
      comments: Number(comments.rows[0]?.total || 0),
      messages: Number(messages.rows[0]?.total || 0)
    },
    registrations: registrations.rows,
    engagement: engagement.rows,
    dailyActive: dailyActive.rows,
    retention: retention.rows,
    geography: geography.rows,
    topContent: topContent.rows,
    system: await health(),
    definitions: {
      activeUsers: "Distinct accounts with a sign-in, video, like, comment or sent message during the selected period.",
      retention: "Weekly signup cohorts; Day 1, 7 and 30 measure activity in the 24-hour window beginning on that day after signup. Recent cohorts are blank until mature.",
      geography: "Business listing country and listing engagement only. Personal user country is not collected in the current schema."
    }
  });
}));

router.get("/analytics/export.csv", core.requirePermission("analytics.read"), core.asyncRoute(async (req, res) => {
  const days = [7,30,90,365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const result = await db.query(`WITH dates AS (
      SELECT generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day')::date AS report_date
    ), activity AS (
      SELECT created_at::date AS report_date, user_id FROM sessions WHERE created_at >= CURRENT_DATE - ($1::int - 1)
      UNION ALL SELECT created_at::date, user_id FROM videos WHERE created_at >= CURRENT_DATE - ($1::int - 1)
      UNION ALL SELECT created_at::date, user_id FROM video_likes WHERE created_at >= CURRENT_DATE - ($1::int - 1)
      UNION ALL SELECT created_at::date, user_id FROM video_comments WHERE created_at >= CURRENT_DATE - ($1::int - 1)
      UNION ALL SELECT created_at::date, sender_id FROM messages WHERE created_at >= CURRENT_DATE - ($1::int - 1)
    ), active AS (
      SELECT report_date, COUNT(DISTINCT user_id)::int AS daily_active_users FROM activity GROUP BY report_date
    ), registrations AS (
      SELECT created_at::date AS report_date, COUNT(*)::int AS registrations FROM users
      WHERE created_at >= CURRENT_DATE - ($1::int - 1) GROUP BY 1
    ), likes_daily AS (
      SELECT created_at::date AS report_date, COUNT(*)::int AS likes FROM video_likes
      WHERE created_at >= CURRENT_DATE - ($1::int - 1) GROUP BY 1
    ), comments_daily AS (
      SELECT created_at::date AS report_date, COUNT(*)::int AS comments FROM video_comments
      WHERE created_at >= CURRENT_DATE - ($1::int - 1) GROUP BY 1
    ), messages_daily AS (
      SELECT created_at::date AS report_date, COUNT(*)::int AS messages FROM messages
      WHERE created_at >= CURRENT_DATE - ($1::int - 1) GROUP BY 1
    )
    SELECT d.report_date, COALESCE(r.registrations,0)::int AS registrations,
      COALESCE(a.daily_active_users,0)::int AS daily_active_users, COALESCE(l.likes,0)::int AS likes,
      COALESCE(c.comments,0)::int AS comments, COALESCE(m.messages,0)::int AS messages
    FROM dates d LEFT JOIN registrations r USING(report_date) LEFT JOIN active a USING(report_date)
      LEFT JOIN likes_daily l USING(report_date) LEFT JOIN comments_daily c USING(report_date)
      LEFT JOIN messages_daily m USING(report_date) ORDER BY d.report_date`, [days]);
  const quote = (value) => `"${String(value ?? "").replace(/"/g,'""')}"`;
  const lines = [["date","registrations","daily_active_users","likes","comments","messages"],
    ...result.rows.map(row => [row.report_date, row.registrations, row.daily_active_users, row.likes, row.comments, row.messages])]
    .map(row => row.map(quote).join(","));
  res.set("Content-Type","text/csv; charset=utf-8");
  res.set("Content-Disposition",`attachment; filename="galaxy-analytics-${days}d.csv"`);
  return res.send(lines.join("\n"));
}));

/** Phase Three aggregate reporting: finance, acquisition, audience and moderation. */
router.get("/analytics/phase-three", core.requirePermission("analytics.read"), core.asyncRoute(async (req, res) => {
  const days = [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const interval = `${days} days`;
  const financeAllowed = can(req.admin, "finance.read");
  const moderationAllowed = can(req.admin, "moderation.read");
  const [revenue, revenueDaily, paymentStates, acquisition, audience, moderation, moderationDaily, reportReasons] = await Promise.all([
    financeAllowed ? db.query(`WITH receipts AS (
        SELECT UPPER(currency) AS currency, amount::numeric AS amount, created_at
        FROM mobile_money_payments WHERE status = 'successful'
        UNION ALL
        SELECT UPPER(currency), amount_cents::numeric / 100, created_at
        FROM business_boosts b WHERE checkout_session_id IS NOT NULL AND status IN ('active','expired')
          AND NOT EXISTS (SELECT 1 FROM mobile_money_payments m WHERE m.tx_ref = b.checkout_session_id AND m.status = 'successful')
      )
      SELECT currency, COALESCE(SUM(amount),0)::numeric(16,2) AS lifetime,
        COALESCE(SUM(amount) FILTER (WHERE created_at >= NOW() - $1::interval),0)::numeric(16,2) AS period,
        COALESCE(SUM(amount) FILTER (WHERE created_at >= CURRENT_DATE),0)::numeric(16,2) AS today,
        COUNT(*) FILTER (WHERE created_at >= NOW() - $1::interval)::int AS transactions
      FROM receipts GROUP BY currency ORDER BY currency`, [interval]) : Promise.resolve({ rows: [] }),
    financeAllowed ? db.query(`WITH dates AS (
        SELECT generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day')::date AS day
      ), receipts AS (
        SELECT UPPER(currency) AS currency, amount::numeric AS amount, created_at
        FROM mobile_money_payments WHERE status = 'successful' AND created_at >= CURRENT_DATE - ($1::int - 1)
        UNION ALL
        SELECT UPPER(currency), amount_cents::numeric / 100, created_at
        FROM business_boosts b WHERE checkout_session_id IS NOT NULL AND status IN ('active','expired')
          AND NOT EXISTS (SELECT 1 FROM mobile_money_payments m WHERE m.tx_ref = b.checkout_session_id AND m.status = 'successful')
          AND created_at >= CURRENT_DATE - ($1::int - 1)
      )
      SELECT d.day, r.currency, COALESCE(SUM(r.amount),0)::numeric(16,2) AS revenue
      FROM dates d LEFT JOIN receipts r ON r.created_at::date = d.day
      GROUP BY d.day, r.currency ORDER BY d.day, r.currency`, [days]) : Promise.resolve({ rows: [] }),
    financeAllowed ? db.query(`SELECT status, COUNT(*)::int AS total
      FROM mobile_money_payments WHERE created_at >= NOW() - $1::interval
      GROUP BY status ORDER BY status`, [interval]) : Promise.resolve({ rows: [] }),
    db.query(`SELECT COUNT(*)::int AS registered,
        COUNT(*) FILTER (WHERE avatar_url IS NOT NULL AND BTRIM(avatar_url) <> '')::int AS avatar_added,
        COUNT(*) FILTER (WHERE bio IS NOT NULL AND BTRIM(bio) <> '')::int AS bio_added,
        COUNT(*) FILTER (WHERE avatar_url IS NOT NULL AND BTRIM(avatar_url) <> ''
          AND bio IS NOT NULL AND BTRIM(bio) <> '')::int AS profile_basics_complete,
        COUNT(*) FILTER (WHERE created_at >= NOW() - $1::interval)::int AS registrations_in_period,
        COUNT(*) FILTER (WHERE created_at >= NOW() - $1::interval AND avatar_url IS NOT NULL AND BTRIM(avatar_url) <> '')::int AS new_users_with_avatar
      FROM users`, [interval]),
    db.query(`WITH activity AS (
        SELECT created_at::date AS day, user_id FROM sessions WHERE created_at >= CURRENT_DATE - ($1::int - 1)
        UNION ALL SELECT created_at::date, user_id FROM videos WHERE created_at >= CURRENT_DATE - ($1::int - 1)
        UNION ALL SELECT created_at::date, user_id FROM video_likes WHERE created_at >= CURRENT_DATE - ($1::int - 1)
        UNION ALL SELECT created_at::date, user_id FROM video_comments WHERE created_at >= CURRENT_DATE - ($1::int - 1)
        UNION ALL SELECT created_at::date, sender_id FROM messages WHERE created_at >= CURRENT_DATE - ($1::int - 1)
      ), dates AS (
        SELECT generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day')::date AS day
      )
      SELECT d.day, COUNT(DISTINCT a.user_id)::int AS active_users
      FROM dates d LEFT JOIN activity a ON a.day = d.day GROUP BY d.day ORDER BY d.day`, [days]),
    moderationAllowed ? db.query(`SELECT COUNT(*)::int AS reports_total,
        COUNT(*) FILTER (WHERE status IN ('open','reviewing','awaiting_info','escalated'))::int AS open,
        COUNT(*) FILTER (WHERE status = 'open')::int AS new,
        COUNT(*) FILTER (WHERE status = 'escalated')::int AS escalated,
        COUNT(*) FILTER (WHERE status IN ('resolved','closed','dismissed'))::int AS resolved_or_closed,
        ROUND(AVG(EXTRACT(EPOCH FROM (reviewed_at - created_at))/3600)
          FILTER (WHERE reviewed_at IS NOT NULL AND status IN ('resolved','closed','dismissed'))::numeric,1) AS avg_resolution_hours
      FROM user_reports WHERE created_at >= NOW() - $1::interval`, [interval]) : Promise.resolve({ rows: [] }),
    moderationAllowed ? db.query(`SELECT dates.day,
        COUNT(r.id)::int AS reports_received,
        COUNT(r.id) FILTER (WHERE r.status IN ('resolved','closed','dismissed'))::int AS reports_closed
      FROM generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day') AS dates(day)
      LEFT JOIN user_reports r ON r.created_at::date = dates.day
      GROUP BY dates.day ORDER BY dates.day`, [days]) : Promise.resolve({ rows: [] }),
    moderationAllowed ? db.query(`SELECT reason, COUNT(*)::int AS total
      FROM user_reports WHERE created_at >= NOW() - $1::interval
      GROUP BY reason ORDER BY total DESC, reason LIMIT 8`, [interval]) : Promise.resolve({ rows: [] })
  ]);
  const revenueByCurrency = revenue.rows.map(row => ({
    currency: row.currency, lifetime: Number(row.lifetime), period: Number(row.period),
    today: Number(row.today), transactions: row.transactions
  }));
  const revenueTrend = revenueDaily.rows.map(row => ({
    date: row.day, currency: row.currency, revenue: Number(row.revenue)
  }));
  res.set("Cache-Control", "no-store");
  return res.json({
    range: days, generatedAt: new Date().toISOString(),
    finance: financeAllowed ? { revenueByCurrency, daily: revenueTrend, paymentStates: paymentStates.rows } : null,
    acquisition: acquisition.rows[0] || {},
    audience: audience.rows,
    moderation: moderationAllowed ? { ...(moderation.rows[0] || {}), daily: moderationDaily.rows, topReasons: reportReasons.rows } : null,
    definitions: {
      revenue: "Successful Mobile Money receipts plus paid Stripe business boosts. Amounts remain grouped by currency and are not added across currencies.",
      acquisition: "Profile setup is a current-state proxy based on avatar and non-empty bio. Galaxy does not yet record a step-by-step onboarding event funnel or acquisition source.",
      audience: "Daily active accounts are distinct users with a session, video, like, comment or sent message that day.",
      moderation: "Resolution time is measured from report creation to reviewed_at for resolved, closed or dismissed cases."
    }
  });
}));

/** Phase Four growth and conversion intelligence. Aggregate-only; no personal identifiers leave the API. */
router.get("/analytics/phase-four", core.requirePermission("analytics.read"), core.asyncRoute(async (req, res) => {
  const days = [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const interval = `${days} days`;
  const [funnel, sources, creators, comparison] = await Promise.all([
    db.query(`WITH cohort AS (
        SELECT u.id,
          (u.avatar_url IS NOT NULL AND BTRIM(u.avatar_url) <> ''
            AND u.bio IS NOT NULL AND BTRIM(u.bio) <> '') AS profile_complete,
          EXISTS (SELECT 1 FROM videos v WHERE v.user_id = u.id) AS published_video,
          (EXISTS (SELECT 1 FROM video_likes l WHERE l.user_id = u.id)
            OR EXISTS (SELECT 1 FROM video_comments c WHERE c.user_id = u.id)
            OR EXISTS (SELECT 1 FROM messages m WHERE m.sender_id = u.id)) AS interacted
        FROM users u WHERE u.created_at >= NOW() - $1::interval
      )
      SELECT COUNT(*)::int AS registered,
        COUNT(*) FILTER (WHERE profile_complete)::int AS profile_complete,
        COUNT(*) FILTER (WHERE published_video)::int AS first_video,
        COUNT(*) FILTER (WHERE interacted)::int AS first_interaction
      FROM cohort`, [interval]),
    db.query(`SELECT COALESCE(NULLIF(BTRIM(to_jsonb(u)->>'signup_source'), ''),
          NULLIF(BTRIM(to_jsonb(u)->>'referral_source'), ''),
          NULLIF(BTRIM(to_jsonb(u)->>'acquisition_source'), ''),
          'Unattributed') AS source,
        COUNT(*)::int AS signups
      FROM users u WHERE u.created_at >= NOW() - $1::interval
      GROUP BY 1 ORDER BY signups DESC, source LIMIT 12`, [interval]),
    db.query(`WITH published AS (
        SELECT user_id, COUNT(*)::int AS videos FROM videos
        WHERE created_at >= NOW() - $1::interval AND moderation_status <> 'removed' GROUP BY user_id
      ), likes AS (
        SELECT v.user_id, COUNT(*)::int AS likes FROM video_likes l
        JOIN videos v ON v.id = l.video_id
        WHERE l.created_at >= NOW() - $1::interval AND v.moderation_status <> 'removed' GROUP BY v.user_id
      ), comments AS (
        SELECT v.user_id, COUNT(*)::int AS comments FROM video_comments c
        JOIN videos v ON v.id = c.video_id
        WHERE c.created_at >= NOW() - $1::interval AND v.moderation_status <> 'removed' GROUP BY v.user_id
      ), followers AS (
        SELECT following_id AS user_id, COUNT(*)::int AS followers FROM user_follows GROUP BY following_id
      )
      SELECT u.username, COALESCE(p.videos,0)::int AS videos,
        COALESCE(l.likes,0)::int AS likes, COALESCE(c.comments,0)::int AS comments,
        COALESCE(f.followers,0)::int AS followers
      FROM users u LEFT JOIN published p ON p.user_id = u.id
      LEFT JOIN likes l ON l.user_id = u.id LEFT JOIN comments c ON c.user_id = u.id
      LEFT JOIN followers f ON f.user_id = u.id
      WHERE COALESCE(p.videos,0) + COALESCE(l.likes,0) + COALESCE(c.comments,0) > 0
      ORDER BY (COALESCE(l.likes,0) * 3 + COALESCE(c.comments,0) * 2 + COALESCE(f.followers,0)) DESC,
        videos DESC LIMIT 10`, [interval]),
    db.query(`SELECT metric, current_period, previous_period,
        CASE WHEN previous_period = 0 THEN NULL
          ELSE ROUND(100.0 * (current_period - previous_period) / previous_period, 1) END AS change_percent
      FROM (
        SELECT 'Registrations'::text AS metric,
          COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day'))::int AS current_period,
          COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '2 day')
            AND created_at < NOW() - ($1::int * INTERVAL '1 day'))::int AS previous_period FROM users
        UNION ALL
        SELECT 'Videos', COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day'))::int,
          COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '2 day')
            AND created_at < NOW() - ($1::int * INTERVAL '1 day'))::int FROM videos
        UNION ALL
        SELECT 'Likes', COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day'))::int,
          COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '2 day')
            AND created_at < NOW() - ($1::int * INTERVAL '1 day'))::int FROM video_likes
        UNION ALL
        SELECT 'Comments', COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day'))::int,
          COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '2 day')
            AND created_at < NOW() - ($1::int * INTERVAL '1 day'))::int FROM video_comments
        UNION ALL
        SELECT 'Follows', COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day'))::int,
          COUNT(*) FILTER (WHERE created_at >= NOW() - ($1::int * INTERVAL '2 day')
            AND created_at < NOW() - ($1::int * INTERVAL '1 day'))::int FROM user_follows
      ) comparison ORDER BY metric`, [days])
  ]);
  const steps = funnel.rows[0] || {};
  const registered = Number(steps.registered || 0);
  res.set("Cache-Control", "no-store");
  return res.json({
    range: days, generatedAt: new Date().toISOString(),
    funnel: { steps: [
      { key: "registered", label: "Registered", users: registered, conversion: registered ? 100 : 0 },
      { key: "profile_complete", label: "Profile basics complete", users: Number(steps.profile_complete || 0), conversion: registered ? Math.round(Number(steps.profile_complete || 0) / registered * 1000) / 10 : 0 },
      { key: "first_video", label: "Published a first video", users: Number(steps.first_video || 0), conversion: registered ? Math.round(Number(steps.first_video || 0) / registered * 1000) / 10 : 0 },
      { key: "first_interaction", label: "Made a first interaction", users: Number(steps.first_interaction || 0), conversion: registered ? Math.round(Number(steps.first_interaction || 0) / registered * 1000) / 10 : 0 }
    ], note: "Users registered in the selected period, checked against their current profile and lifetime activity. This is a cohort conversion snapshot, not timestamped step-by-step onboarding analytics." },
    acquisition: { sources: sources.rows, note: "Only signup_source, referral_source or acquisition_source values already stored on user records are counted. Missing values are grouped as Unattributed; historical sources are not inferred." },
    creators: creators.rows, comparison: comparison.rows,
    definitions: {
      creatorScore: "Leaderboard ordering uses period likes × 3, comments × 2 and current follower count. Component metrics are displayed separately.",
      growth: "Compares the selected number of days ending now with the immediately preceding equal-length period."
    }
  });
}));


/** Phase Five predictive intelligence. Forecasts are lightweight trend estimates, not guarantees. */
router.get("/analytics/phase-five", core.requirePermission("analytics.read"), core.asyncRoute(async (req, res) => {
  const days = [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const financeAllowed = can(req.admin, "finance.read");
  const [daily, inactivity, revenueDaily] = await Promise.all([
    db.query(`WITH dates AS (
        SELECT generate_series(CURRENT_DATE - INTERVAL '34 days', CURRENT_DATE, INTERVAL '1 day')::date AS day
      ), registrations AS (
        SELECT created_at::date AS day, COUNT(*)::int AS total FROM users
        WHERE created_at >= CURRENT_DATE - INTERVAL '34 days' GROUP BY 1
      ), videos AS (
        SELECT created_at::date AS day, COUNT(*)::int AS total FROM videos
        WHERE created_at >= CURRENT_DATE - INTERVAL '34 days' GROUP BY 1
      ), creators AS (
        SELECT created_at::date AS day, COUNT(DISTINCT user_id)::int AS total FROM videos
        WHERE created_at >= CURRENT_DATE - INTERVAL '34 days' GROUP BY 1
      ), interactions AS (
        SELECT created_at::date AS day, COUNT(*)::int AS total FROM (
          SELECT created_at FROM video_likes WHERE created_at >= CURRENT_DATE - INTERVAL '34 days'
          UNION ALL SELECT created_at FROM video_comments WHERE created_at >= CURRENT_DATE - INTERVAL '34 days'
          UNION ALL SELECT created_at FROM messages WHERE created_at >= CURRENT_DATE - INTERVAL '34 days'
        ) events GROUP BY 1
      )
      SELECT d.day, COALESCE(r.total,0)::int AS registrations,
        COALESCE(v.total,0)::int AS videos, COALESCE(c.total,0)::int AS creators,
        COALESCE(i.total,0)::int AS interactions
      FROM dates d LEFT JOIN registrations r ON r.day=d.day
      LEFT JOIN videos v ON v.day=d.day LEFT JOIN creators c ON c.day=d.day
      LEFT JOIN interactions i ON i.day=d.day
      ORDER BY d.day`).catch(error => { console.error("Phase Five daily metrics unavailable:", error.message); return { rows: [] }; }),
    db.query(`WITH activity AS (
        SELECT user_id, MAX(created_at) AS last_activity FROM (
          SELECT user_id, created_at FROM videos
          UNION ALL SELECT user_id, created_at FROM video_likes
          UNION ALL SELECT user_id, created_at FROM video_comments
          UNION ALL SELECT sender_id AS user_id, created_at FROM messages
        ) events GROUP BY user_id
      )
      SELECT COUNT(*) FILTER (WHERE u.created_at <= NOW() - INTERVAL '14 days'
          AND COALESCE(a.last_activity,u.created_at) < NOW() - INTERVAL '14 days')::int AS inactive_14_days,
        COUNT(*) FILTER (WHERE u.created_at <= NOW() - INTERVAL '30 days'
          AND COALESCE(a.last_activity,u.created_at) < NOW() - INTERVAL '30 days')::int AS inactive_30_days,
        COUNT(*) FILTER (WHERE u.created_at > NOW() - INTERVAL '14 days')::int AS too_new_to_assess,
        COUNT(*)::int AS registered_users
      FROM users u LEFT JOIN activity a ON a.user_id=u.id WHERE u.is_active=TRUE`).catch(error => { console.error("Phase Five inactivity metrics unavailable:", error.message); return { rows: [] }; }),
    financeAllowed ? db.query(`WITH receipts AS (
        SELECT UPPER(currency) AS currency, amount::numeric AS amount, created_at
        FROM mobile_money_payments WHERE status='successful'
        UNION ALL
        SELECT UPPER(currency), amount_cents::numeric/100, created_at
        FROM business_boosts b WHERE checkout_session_id IS NOT NULL AND status IN ('active','expired')
          AND NOT EXISTS (SELECT 1 FROM mobile_money_payments m
            WHERE m.tx_ref=b.checkout_session_id AND m.status='successful')
      )
      SELECT created_at::date AS day, currency, SUM(amount)::numeric(16,2) AS revenue
      FROM receipts WHERE created_at >= CURRENT_DATE - INTERVAL '27 days'
      GROUP BY 1,2`).catch(error => { console.error("Phase Five revenue metrics unavailable:", error.message); return { rows: [] }; }) : Promise.resolve({rows:[]})
  ]);

  const points = daily.rows.map(row => ({
    date: row.day, registrations: Number(row.registrations),
    videos: Number(row.videos), creators: Number(row.creators), interactions: Number(row.interactions)
  }));
  const forecast = (key) => {
    const values = points.slice(-28).map((p,i) => ({x:i,y:p[key]}));
    const n=values.length, meanX=values.reduce((s,p)=>s+p.x,0)/Math.max(n,1);
    const meanY=values.reduce((s,p)=>s+p.y,0)/Math.max(n,1);
    const denominator=values.reduce((s,p)=>s+(p.x-meanX)**2,0);
    const slope=denominator ? values.reduce((s,p)=>s+(p.x-meanX)*(p.y-meanY),0)/denominator : 0;
    const intercept=meanY-slope*meanX;
    const projected=Array.from({length:7},(_,i)=>Math.max(0,intercept+slope*(n+i)));
    return { next_7_days: Math.round(projected.reduce((s,v)=>s+v,0)*10)/10,
      daily_average: Math.round((projected.reduce((s,v)=>s+v,0)/7)*10)/10,
      direction: slope > 0.05 ? "up" : slope < -0.05 ? "down" : "stable",
      note:"Linear trend estimate from the latest 28 daily observations; not a guarantee." };
  };
  const anomalies=[];
  for (const key of ["registrations","videos","interactions"]) {
    const baseline=points.slice(0,28).map(p=>p[key]);
    const avg=baseline.reduce((s,v)=>s+v,0)/Math.max(baseline.length,1);
    const variance=baseline.reduce((s,v)=>s+(v-avg)**2,0)/Math.max(baseline.length,1);
    const sd=Math.sqrt(variance);
    for (const p of points.slice(28)) {
      const value=p[key];
      if (baseline.length>=14 && (value > avg+2*Math.max(sd,1) || value < avg-2*Math.max(sd,1))) {
        anomalies.push({date:p.date,metric:key,value,baseline_average:Math.round(avg*10)/10,
          signal:value>avg?"unusually_high":"unusually_low"});
      }
    }
  }
  const inactive=inactivity.rows[0]||{};
  const revenueForecast=[];
  if (financeAllowed) {
    const currencies=[...new Set(revenueDaily.rows.map(r=>r.currency))];
    for (const currency of currencies) {
      const values=revenueDaily.rows.filter(r=>r.currency===currency);
      const sum=values.reduce((s,r)=>s+Number(r.revenue),0);
      const avg=sum/28;
      revenueForecast.push({currency,observed_28_day_total:Math.round(sum*100)/100,
        simple_7_day_run_rate:Math.round(avg*7*100)/100,
        note:"Run-rate estimate from the previous 28 days of successful receipts; shown separately by currency."});
    }
  }
  res.set("Cache-Control","no-store");
  return res.json({
    range:days,generatedAt:new Date().toISOString(),
    forecasts:{registrations:forecast("registrations"),videos:forecast("videos"), creators:forecast("creators"),
      interactions:forecast("interactions"),revenue:financeAllowed?revenueForecast:null},
    churn:{inactive_14_days:Number(inactive.inactive_14_days||0),
      inactive_30_days:Number(inactive.inactive_30_days||0),
      too_new_to_assess:Number(inactive.too_new_to_assess||0),
      active_accounts_assessed:Number(inactive.registered_users||0),
      note:"Inactivity risk proxy based on the latest recorded video, like, comment or sent message. Session timestamps are excluded because they are not consistently available across deployed database versions. It is not a trained churn model."},
    anomalies,
    daily:points.slice(-days),
    definitions:{forecast:"Simple linear trend and recent run-rate estimates; no machine-learning model is implied.",
      anomaly:"Daily values outside two standard deviations of the preceding 28-day baseline; low-volume metrics can be noisy."}
  });
}));

module.exports = router;
