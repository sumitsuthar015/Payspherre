import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { Staff } from '../models/index.js';

await mongoose.connect(process.env.MONGO_URI, { dbName: 'paysphere' });
for (const [username, role, password] of [
  ['employee1', 'employee', process.env.EMPLOYEE_PASSWORD],
  ['manager1', 'manager', process.env.MANAGER_PASSWORD],
]) {
  if (!password) throw new Error(`Set a password for ${username} in .env`);
  await Staff.updateOne(
    { username },
    { $set: { role, passwordHash: await bcrypt.hash(password, 10) }, $inc: { tokenVersion: 1 } },
    { upsert: true },
  );
  console.log('Ready:', username);
}
await mongoose.disconnect();
