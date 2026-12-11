import assert from "node:assert/strict";
import { test } from "node:test";
import { boardsIn, guessTokens } from "./board-urls.ts";

test("boards are read out of page links and requests", () => {
  assert.deepEqual(
    boardsIn([
      "https://jobs.ashbyhq.com/runway-ml/28e151ac-cb29",
      "https://jobs.ashbyhq.com/runway-ml/b283e7c0",
      "https://api.ashbyhq.com/posting-api/job-board/melio-payments",
      "https://boards-api.greenhouse.io/v1/boards/tripactions/jobs",
      "https://boards.greenhouse.io/embed/job_board/js?for=stashinvest",
      "https://job-boards.greenhouse.io/xai/jobs/5274048007",
      "https://apply.workable.com/kuda/j/82E249C10F",
      "https://onafriq.bamboohr.com/careers",
      "https://mono9eu.breezy.hr/p/abc",
      "https://sunking.pinpointhq.com/en/postings/1",
      "https://jobs.gem.com/retool/4003629005",
      "https://jobs.lever.co/finix/3928",
      "https://example.com/careers",
      "https://www.bamboohr.com/pricing",
    ]),
    [
      ["ashby", "runway-ml"], ["ashby", "melio-payments"], ["greenhouse", "tripactions"], ["greenhouse", "stashinvest"],
      ["greenhouse", "xai"], ["workable", "kuda"], ["bamboohr", "onafriq"], ["breezy", "mono9eu"], ["pinpoint", "sunking"],
      ["gem", "retool"], ["lever", "finix"],
    ],
  );
});

test("boards on the larger job systems are read out of links and requests", () => {
  assert.deepEqual(
    boardsIn([
      "https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Engineer_JR1",
      "https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs",
      "https://Salesforce.wd12.myworkdayjobs.com/External_Career_Site",
      "https://acme.wd1.myworkdayjobs.com/Careers/job/Austin/Engineer_R1",
      "https://wd3.myworkdaysite.com/en-US/recruiting/acme/AcmeCareers/job/1",
      "https://jobs.smartrecruiters.com/BoschGroup/744000166579619-sap-warehouse",
      "https://api.smartrecruiters.com/v1/companies/ServiceNow/postings?limit=100",
      "https://bunq.recruitee.com/o/finance-analyst",
      "https://personio.jobs.personio.de/job/2919711",
      "https://ottonova.jobs.personio.com/xml",
      "https://polestar.teamtailor.com/jobs/8858937-digital-marketing",
      "https://aplayers.na.teamtailor.com/jobs/123-engineer",
      "https://ats.rippling.com/rippling/jobs/84d388b6-7656-434c-8862-0312eb6b97ac",
      "https://ats.rippling.com/api/v2/board/acme-co/jobs?page=0",
      "https://careers.kula.ai/hire/9825",
      "https://careers.kula.ai/api/internal/ats_job_posts?accountName=widgets&page=1",
      "https://bitovi.applytojob.com/apply/Vrkgk1TRTa/AI-Engineer",
      "https://app.jazz.co/feeds/export/jobs/autorabit",
      "https://jobs.jobvite.com/barracuda-networks-inc/job/oWvNAfwy",
      "https://careers-peraton.icims.com/jobs/183717/technology-integration-lead/job?in_iframe=1",
    ]),
    [
      ["workday", "nvidia/wd5/NVIDIAExternalCareerSite"], ["workday", "salesforce/wd12/External_Career_Site"],
      ["workday", "acme/wd1/Careers"], ["workday", "acme/wd3/AcmeCareers"], ["smartrecruiters", "BoschGroup"], ["smartrecruiters", "ServiceNow"],
      ["recruitee", "bunq"], ["personio", "personio"], ["personio", "ottonova"], ["teamtailor", "polestar"], ["teamtailor", "aplayers.na"],
      ["rippling", "rippling"], ["rippling", "acme-co"], ["kula", "hire"], ["kula", "widgets"], ["jazzhr", "bitovi"],
      ["jazzhr", "autorabit"], ["jobvite", "barracuda-networks-inc"], ["icims", "careers-peraton"],
    ],
  );
});

test("boards on the enterprise job systems are read out of links and requests", () => {
  assert.deepEqual(
    boardsIn([
      "https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/cx_1001/job/210715495",
      "https://iaziqy.fa.ocs.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&finder=findReqs;siteNumber=UberCareers,limit=25",
      "https://career5.successfactors.eu/career?company=EonProd&career_ns=job_listing&career_job_req_id=222706",
      "https://bnsf.jobs2web.com/job/Northtown-Manager/1457964600/",
      "https://recruiting.ultipro.com/che1023crry/JobBoard/F99546C8-1543-437D-B13B-AC58C6E27205/OpportunityDetail?opportunityId=1",
      "https://paypal.eightfold.ai/careers/job/274922258344?domain=paypal.com",
      "https://recruiting.paylocity.com/Recruiting/Jobs/All/03F36B35-3432-4f10-a387-a53da9a30e5a",
      "https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=0E4AB09A-211a-461f-9d28-42e5fb23644d&ccId=19000101_000001",
      "https://circlek.phenompeople.com/global/en/home",
      "https://koch.avature.net/en_US/careers/JobDetail/Field-Sales-Manager/199132",
    ]),
    [
      ["oracle", "jpmc.fa/CX_1001"], ["oracle", "iaziqy.fa.ocs/UberCareers"], ["successfactors", "career5.successfactors.eu/EonProd"],
      ["successfactors", "bnsf.jobs2web.com"], ["ukg", "recruiting.ultipro.com/CHE1023CRRY/f99546c8-1543-437d-b13b-ac58c6e27205"],
      ["eightfold", "paypal/paypal.com"], ["paylocity", "03f36b35-3432-4f10-a387-a53da9a30e5a"], ["adp", "0e4ab09a-211a-461f-9d28-42e5fb23644d"],
      ["phenom", "circlek"], ["avature", "koch/careers"],
    ],
  );
});

test("the job systems' own pages and shared files are not boards", () => {
  assert.deepEqual(
    boardsIn([
      "https://nvidia.wd5.myworkdayjobs.com/wday/asset/ux/app.js",
      "https://acme.wd1.myworkdayjobs.com/en-US",
      "https://jobs.smartrecruiters.com/oneclick-ui/company/x",
      "https://jobs.smartrecruiters.com/sr-jobs/search?keyword=engineer",
      "https://careers.kula.ai/_next/static/chunks/main.js",
      "https://ats.rippling.com/static/app.js",
      "https://app.applytojob.com/notfound.html",
      "https://www.icims.com/jobs/",
      "https://cdn.recruitee.com/x.png",
      "https://objectstorage.us-ashburn-1.oraclecloud.com/n/x/b/y/o/z.js",
      "https://pp-cdn.phenompeople.com/CareerConnectResources/x.js",
      "https://www.successfactors.com/career?company=x",
      "https://eightfold.ai/careers",
      "https://recruiting.paylocity.com/recruiting/jobs/Apply/4721602",
    ]),
    [],
  );
});

test("token guesses come from the name and the domain", () => {
  assert.deepEqual(guessTokens("Yellow Card", "yellowcard.io"), ["yellowcard", "yellow-card"]);
  assert.deepEqual(guessTokens("Navan", "navan.com"), ["navan"]);
});
