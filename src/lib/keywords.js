// Local keyword matching between a job description and the candidate's resume.
// No AI calls: a fixed skill dictionary with word-boundary regexes.

// [canonical name, regex source]. Case-insensitive unless the entry ends with "!cs".
const SKILLS = [
  // Languages
  ["Python", "\\bpython\\b"],
  ["Java", "\\bjava\\b(?!\\s*script)"],
  ["JavaScript", "\\bjavascript\\b|\\bjs\\b"],
  ["TypeScript", "\\btypescript\\b"],
  ["C++", "\\bc\\+\\+|\\bcpp\\b"],
  ["C#", "\\bc#|\\.net\\b"],
  ["C", "\\bC\\b(?![+#&/-])(?=[ ,/)]| and| or)!cs"],
  ["Go", "\\bgolang\\b|\\bGo\\b(?=[,)/]| and | or | programming| language)!cs"],
  ["Rust", "\\brust\\b"],
  ["Ruby", "\\bruby\\b"],
  ["PHP", "\\bphp\\b"],
  ["Swift", "\\bswift\\b"],
  ["Kotlin", "\\bkotlin\\b"],
  ["Scala", "\\bscala\\b"],
  ["R", "\\bR\\b(?![&'.-])(?=[ ,/)]| and| or)!cs"],
  ["MATLAB", "\\bmatlab\\b"],
  ["SQL", "\\bsql\\b"],
  ["Bash", "\\bbash\\b|\\bshell scripting\\b"],
  ["HTML/CSS", "\\bhtml5?\\b|\\bcss3?\\b"],
  ["Verilog", "\\bverilog\\b|\\bsystemverilog\\b"],
  ["VHDL", "\\bvhdl\\b"],
  ["Assembly", "\\bassembly\\b"],
  ["Julia", "\\bjulia\\b"],
  // Web / backend
  // Case-sensitive so the verb ("react to feedback") doesn't count.
  ["React", "\\bReact(\\.js|JS)?\\b(?! Native)(?! (to|quickly|swiftly)\\b)|\\b[Rr]eact\\.?js\\b!cs"],
  ["React Native", "\\breact native\\b"],
  ["Next.js", "\\bnext\\.?js\\b"],
  ["Vue", "\\bvue(\\.js)?\\b"],
  ["Angular", "\\bangular\\b"],
  ["Node.js", "\\bnode(\\.js|js)?\\b"],
  // Only the framework: "Express.js", or "Express" in a list ("Node, Express"), not "express interest".
  ["Express", "\\b[Ee]xpress\\.?js\\b|\\bExpress\\b(?=\\s*[,/)]|\\s+(and|or)\\s)|\\b[Nn]ode(\\.?js)?\\s*[/&,]\\s*[Ee]xpress\\b!cs"],
  ["Django", "\\bdjango\\b"],
  ["Flask", "\\bflask\\b"],
  ["FastAPI", "\\bfastapi\\b"],
  // Not the season ("Spring 2027 internship").
  ["Spring", "\\bspring[ -]?(boot|framework|mvc|cloud|data|batch)\\b|\\bjava ?/ ?spring\\b|\\bspring ?/ ?hibernate\\b"],
  ["Rails", "\\brails\\b"],
  ["GraphQL", "\\bgraphql\\b"],
  // Not "the rest of the team".
  ["REST APIs", "\\bREST(ful)?\\b|\\b[Rr]estful\\b|\\b[Rr]est ?(API|api)s?\\b!cs"],
  ["gRPC", "\\bgrpc\\b"],
  ["Microservices", "\\bmicroservices?\\b"],
  // Data / ML
  ["Machine Learning", "\\bmachine learning\\b|\\bml\\b"],
  ["Deep Learning", "\\bdeep learning\\b"],
  ["NLP", "\\bnlp\\b|\\bnatural language processing\\b"],
  ["Computer Vision", "\\bcomputer vision\\b"],
  ["LLMs", "\\bllms?\\b|\\blarge language models?\\b"],
  ["Reinforcement Learning", "\\breinforcement learning\\b"],
  ["PyTorch", "\\bpytorch\\b"],
  ["TensorFlow", "\\btensorflow\\b"],
  ["Keras", "\\bkeras\\b"],
  ["JAX", "\\bjax\\b"],
  ["scikit-learn", "\\bscikit-?learn\\b|\\bsklearn\\b"],
  ["Pandas", "\\bpandas\\b"],
  ["NumPy", "\\bnumpy\\b"],
  ["Spark", "\\b(apache )?spark\\b|\\bpyspark\\b"],
  ["Hadoop", "\\bhadoop\\b"],
  ["Kafka", "\\bkafka\\b"],
  ["Airflow", "\\bairflow\\b"],
  ["dbt", "\\bdbt\\b"],
  ["Snowflake", "\\bsnowflake\\b"],
  ["Databricks", "\\bdatabricks\\b"],
  ["BigQuery", "\\bbigquery\\b"],
  ["ETL", "\\betl\\b|\\belt\\b"],
  ["Data Modeling", "\\bdata model(l)?ing\\b|\\bdata models?\\b"],
  ["Statistics", "\\bstatistic(s|al)\\b"],
  ["A/B Testing", "\\ba/b test(ing)?\\b|\\bexperimentation\\b"],
  ["Regression", "\\bregression\\b"],
  ["Tableau", "\\btableau\\b"],
  ["Power BI", "\\bpower ?bi\\b"],
  ["Looker", "\\blooker\\b"],
  // Not the verb ("you'll excel at").
  ["Excel", "\\bexcel\\b(?! (at|in|as|with|when)\\b)|\\bspreadsheets?\\b"],
  ["Data Visualization", "\\bdata visuali[sz]ation\\b"],
  ["Data Analysis", "\\bdata analy(sis|tics)\\b"],
  // Databases
  ["PostgreSQL", "\\bpostgres(ql)?\\b"],
  ["MySQL", "\\bmysql\\b"],
  ["MongoDB", "\\bmongo(db)?\\b"],
  ["Redis", "\\bredis\\b"],
  ["Elasticsearch", "\\belasticsearch\\b"],
  ["DynamoDB", "\\bdynamodb\\b"],
  ["NoSQL", "\\bnosql\\b"],
  // Cloud / infra
  ["AWS", "\\baws\\b|\\bamazon web services\\b"],
  ["GCP", "\\bgcp\\b|\\bgoogle cloud\\b"],
  ["Azure", "\\bazure\\b"],
  ["Docker", "\\bdocker\\b"],
  ["Kubernetes", "\\bkubernetes\\b|\\bk8s\\b"],
  ["Terraform", "\\bterraform\\b"],
  ["CI/CD", "\\bci/cd\\b|\\bcontinuous (integration|delivery|deployment)\\b"],
  ["Linux", "\\blinux\\b|\\bunix\\b"],
  ["Git", "\\bgit\\b|\\bgithub\\b|\\bgitlab\\b"],
  ["Distributed Systems", "\\bdistributed systems?\\b"],
  ["Networking", "\\bnetworking\\b|\\btcp/ip\\b"],
  // Not "Social Security" or "security clearance".
  ["Security", "\\bcyber ?security\\b|\\b(application|network|information|cloud|software|web|data|product|infrastructure) security\\b|\\bsecurity (engineering|best practices|vulnerabilit\\w*)\\b"],
  // Mobile
  ["iOS", "\\bios\\b"],
  ["Android", "\\bandroid\\b"],
  ["Flutter", "\\bflutter\\b"],
  // Hardware / embedded
  ["Embedded Systems", "\\bembedded\\b"],
  ["FPGA", "\\bfpga\\b"],
  ["PCB Design", "\\bpcb\\b"],
  ["CAD", "\\bcad\\b|\\bsolidworks\\b|\\bautocad\\b"],
  ["CUDA", "\\bcuda\\b"],
  ["ROS", "\\bros2?\\b"],
  ["Robotics", "\\brobotics\\b"],
  ["Signal Processing", "\\bsignal processing\\b|\\bdsp\\b"],
  // Practices / product
  ["Agile", "\\bagile\\b|\\bscrum\\b"],
  ["Testing", "\\bunit test(s|ing)?\\b|\\btest automation\\b|\\bqa\\b"],
  ["Object-Oriented Programming", "\\bobject[- ]oriented\\b|\\boop\\b"],
  ["Data Structures", "\\bdata structures?\\b"],
  ["Algorithms", "\\balgorithms?\\b"],
  ["System Design", "\\bsystem design\\b"],
  ["Product Management", "\\bproduct management\\b|\\broadmaps?\\b"],
  ["Figma", "\\bfigma\\b"],
  ["UX Research", "\\bux research\\b|\\buser research\\b"],
  ["Jira", "\\bjira\\b"],
  ["Financial Modeling", "\\bfinancial model(l)?ing\\b"],
  ["Quantitative Analysis", "\\bquantitative\\b"],
  ["Communication", "\\bcommunication skills\\b"],
];

const COMPILED = SKILLS.map(([name, src]) => {
  const cs = src.endsWith("!cs");
  return [name, new RegExp(cs ? src.slice(0, -3) : src, cs ? "" : "i")];
});

export const SKILL_NAMES = SKILLS.map(([n]) => n);

// Returns canonical skill names mentioned in the text, in dictionary order.
export function extractSkills(text) {
  if (!text) return [];
  const out = [];
  for (const [name, re] of COMPILED) if (re.test(text)) out.push(name);
  return out;
}

// Everything the candidate has: resume text plus any skills listed in the profile.
export function candidateSkills(profile) {
  const listed = (profile.skills || []).flatMap((g) => (typeof g === "string" ? [g] : g.items || []));
  const text = [profile.resumeText || "", listed.join(", ")].join("\n");
  const have = new Set(extractSkills(text));
  // Listed skills that aren't in the dictionary still count when the job names them verbatim.
  for (const s of listed) have.add(String(s).trim());
  return have;
}

// { skills: [{name, have}], found, total }
export function keywordMatch(jobText, profile) {
  const want = extractSkills(jobText);
  const have = candidateSkills(profile);
  const lower = new Set([...have].map((s) => s.toLowerCase()));
  const skills = want.map((name) => ({ name, have: lower.has(name.toLowerCase()) }));
  return { skills, found: skills.filter((s) => s.have).length, total: skills.length };
}
