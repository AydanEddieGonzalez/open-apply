// A made-up profile view for resume template tests.
export const SAMPLE = {
  firstName: "Jordan", lastName: "Rivera",
  email: "jordan@example.com", phone: "555-0100", city: "Austin", state: "TX",
  linkedin: "https://www.linkedin.com/in/jordan-rivera/", github: "https://github.com/jrivera", website: "",
  education: [
    { id: "ed1", school: "Northwind University", degree: "B.S.", major: "Statistics", start: "Aug 2021", end: "May 2025", gpa: "3.8", bullets: ["Dean's list, *four* terms"] },
  ],
  experience: [
    { id: "ex1", title: "Data Intern", company: "Contoso Labs", location: "Austin, TX", start: "Jun 2024", end: "Aug 2024", bullets: ["Built a **churn** model in *Python* that cut misses by 12%", "Wrote __SQL__ checks for 40 tables, see [the write-up](https://example.com/churn)"] },
    { id: "ex2", title: "Research Assistant", company: "Northwind Stats Lab", location: "", start: "Jan 2023", end: "May 2024", bullets: ["Cleaned survey data for 3 studies", "Plotted results in R for a paper draft"] },
  ],
  projects: [
    { id: "pr1", name: "Bus Tracker", tech: "JavaScript, Leaflet", start: "", end: "2023", bullets: ["Mapped live bus positions for 2,000 riders"] },
  ],
  skills: [{ label: "Languages", items: ["Python", "SQL", "R"] }, { label: "", items: ["Git", "Excel"] }],
  other: [{ heading: "Awards", items: ["Northwind Data Prize, 2024"] }],
};
