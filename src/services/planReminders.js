import { User, Project } from '../models/index.js';
import { config } from '../config.js';
import { notify } from './notify.js';
import { readOnlyProjectIds } from './billing.js';

// Plan notices for engineers, delivered as in-app + push notifications. The apps must never
// mention payment, so the wording only talks about the account plan and read-only projects.

const DAY = 86_400_000;
const REMIND_DAYS = 3;
const CHECK_EVERY = 60 * 60 * 1000; // hourly
// Don't announce plans that ended long before this feature existed (e.g. on first deploy).
const ENDED_NOTICE_WINDOW = 7 * DAY;

const fmtDate = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const dayLabel = (n) => (n <= 1 ? 'tomorrow' : `in ${n} days`);

/** One pass: "ends in N days" (up to 3 days before) and "has ended" notices, each sent once per plan period. */
export async function runPlanReminders(now = new Date()) {
  const { freeProjects } = config.billing;
  let reminded = 0;
  let ended = 0;

  const ending = await User.find({
    role: 'engineer',
    planExpiresAt: { $gt: now, $lte: new Date(now.getTime() + REMIND_DAYS * DAY) },
  }).select('planExpiresAt planReminderFor');
  for (const user of ending) {
    if (user.planReminderFor?.getTime() === user.planExpiresAt.getTime()) continue;
    const days = Math.ceil((user.planExpiresAt - now) / DAY);
    const projects = await Project.countDocuments({ engineer: user._id });
    await notify(user._id, {
      type: 'account.plan',
      title: `Your account plan ends ${dayLabel(days)}`,
      body:
        projects > freeProjects
          ? `After ${fmtDate(user.planExpiresAt)}, only ${freeProjects} of your ${projects} projects will stay editable. The others become read-only.`
          : `It ends on ${fmtDate(user.planExpiresAt)}. You can keep working on your current project as usual.`,
    });
    user.planReminderFor = user.planExpiresAt;
    await user.save();
    reminded++;
  }

  const lapsed = await User.find({
    role: 'engineer',
    planExpiresAt: { $lte: now, $gt: new Date(now.getTime() - ENDED_NOTICE_WINDOW) },
  }).select('planExpiresAt planEndedNoticeFor');
  for (const user of lapsed) {
    if (user.planEndedNoticeFor?.getTime() === user.planExpiresAt.getTime()) continue;
    const locked = (await readOnlyProjectIds([user._id])).size;
    await notify(user._id, {
      type: 'account.plan',
      title: 'Your account plan has ended',
      body: locked
        ? `${locked} project${locked === 1 ? ' is' : 's are'} now read-only. You can still open them, but nothing new can be added.`
        : 'You can keep working on your current project as usual.',
    });
    user.planEndedNoticeFor = user.planExpiresAt;
    await user.save();
    ended++;
  }
  return { reminded, ended };
}

/** Start the hourly check (server only, not tests). */
export function startPlanReminders() {
  const tick = () =>
    runPlanReminders().catch((err) => console.error('[plan reminders] failed:', err.message));
  tick();
  setInterval(tick, CHECK_EVERY).unref();
}
