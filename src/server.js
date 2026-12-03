import { validateMockEnvironment } from "./config/env.js";

validateMockEnvironment();

const [
  { default: app },
  { default: connectDB },
  { default: redisClient },
] = await Promise.all([
  import("./app.js"),
  import("./config/mongo.js"),
  import("./config/redis.js"),
]);

const PORT = process.env.PORT;

connectDB().then(() => {
  
  redisClient.ping().then((reply) => {
    console.log(`Redis ping: ${reply}`);
  });

  app.listen(PORT, () => {
    console.log(`MockServer running on port ${PORT}`);
  });
})
.catch((err) => {
  console.log("mongo DB connection failed!", err)
});
