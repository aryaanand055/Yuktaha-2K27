// Usage: npm run make-admin -- someone@example.com
import { connectDb, mongoose, User } from '../src/db.js';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) throw new Error('Give the email of an existing account');
await connectDb();
const r = await User.updateOne({ email, emailVerified: true }, { $set: { role: 'admin' }, $inc: { tokenVersion: 1 } });
console.log(r.matchedCount ? `${email} is now an admin. Log in again to use it.` : `No confirmed account uses ${email}. Sign up on the site first.`);
await mongoose.disconnect();
