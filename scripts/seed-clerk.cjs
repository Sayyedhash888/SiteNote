const { createClerkClient } = require('@clerk/backend');

const emails = ['hashir@sayyed', 'hashir@sayyed.dev'];
const password = '12345678';

function loadDevelopmentEnv() {
  for (const path of ['.dev.vars', '.env']) {
    try { process.loadEnvFile(path); return; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function emailRejected(error) {
  return [400, 422].includes(error.status) && error.errors?.some(detail =>
    ['form_param_format_invalid', 'form_identifier_invalid', 'invalid_email_address'].includes(detail.code) ||
    ((detail.meta?.paramName === 'email_address' || detail.meta?.paramName === 'emailAddress') &&
      !detail.code.includes('exists')));
}

async function seed() {
  loadDevelopmentEnv();
  if (process.env.NODE_ENV === 'production') throw Error('The Clerk seed is disabled in production.');
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey?.startsWith('sk_test_') || secretKey.length === 'sk_test_'.length) {
    throw Error('Set CLERK_SECRET_KEY to a Clerk development instance secret (sk_test_…) in .dev.vars, .env, or your environment.');
  }
  const { users } = createClerkClient({ secretKey });
  const lookup = async email => (await users.getUserList({ emailAddress: [email] })).data.find(user =>
    user.emailAddresses.some(address => address.emailAddress.toLowerCase() === email));

  for (const [index, email] of emails.entries()) {
    try {
      let user = await lookup(email);
      let created = false;
      if (!user) {
        try {
          user = await users.createUser({ emailAddress: [email], password, skipPasswordChecks: true, skipPasswordRequirement: false });
          created = true;
        } catch (error) {
          if (error.status !== 422 || emailRejected(error)) throw error;
          // A concurrent seed may have created the user after the initial lookup.
          user = await lookup(email);
          if (!user) throw error;
        }
      }
      console.log(JSON.stringify({ email, userId: user.id, created, ...(created ? { password } : {}) }));
      return;
    } catch (error) {
      if (index === 0 && emailRejected(error)) continue;
      throw error;
    }
  }
}

seed().catch(error => {
  const details = error.errors?.map(detail => `${detail.code}: ${detail.longMessage || detail.message}`);
  console.error(details?.join('\n') || error.message);
  process.exitCode = 1;
});
