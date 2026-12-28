// Runs once, when the database is first created. The site's account can use its own database and nothing else.
db.getSiblingDB('yuktaha2k27').createUser({
  user: 'yuktaha',
  pwd: process.env.MONGO_PASSWORD,
  roles: [{ role: 'readWrite', db: 'yuktaha2k27' }],
});
