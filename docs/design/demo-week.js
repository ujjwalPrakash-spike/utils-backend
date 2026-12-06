window.DOCKSTATION_DEMO = {
  "generatedAt": "2026-12-07T10:00:00+05:30",
  "asOfDate": "2026-12-07",
  "proseSourceNote": "All Hagen narrative text is labelled fake-gemini-adapter-prose; all dates, counts, slack, and forecasts are scheduler/domain-computed.",
  "authMe": {
    "authenticated": true,
    "session": {
      "id": "ae255e0e-46eb-417f-8409-a91b09df6988",
      "deviceLabel": null,
      "createdAt": "2026-12-06T19:14:16.714Z",
      "expiresAt": "2027-01-05T19:14:16.713Z",
      "lastSeenAt": "2026-12-06T19:14:16.960Z"
    }
  },
  "planBase": {
    "version": {
      "id": "d0251ddc-898b-4a2a-a6ce-325b017e49b2",
      "versionNumber": 1,
      "kind": "base",
      "parentVersionId": null,
      "isCurrent": false,
      "approvalReason": "Demo Week Base Plan",
      "approvedAt": "2026-12-06T19:14:16.735Z"
    },
    "goals": [
      {
        "id": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "workspace": "ce",
        "title": "Geotech Syllabus Finish",
        "outcome": "initial_syllabus",
        "targetDate": "2026-12-20",
        "isProtected": true,
        "successCriteria": null,
        "createdAt": "2026-12-06T19:14:16.735Z"
      },
      {
        "id": "e69b0b6b-0c03-4893-ba3b-2b48cc7694c5",
        "workspace": "placement",
        "title": "Striver 4-Month Readiness",
        "outcome": "dsa_4m",
        "targetDate": "2027-02-01",
        "isProtected": false,
        "successCriteria": null,
        "createdAt": "2026-12-06T19:14:16.735Z"
      }
    ],
    "milestones": [
      {
        "id": "12fabb86-a272-4a87-992e-efbbb0911253",
        "code": "CE-GEO-03",
        "title": "Index Properties",
        "goalId": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "kind": "study",
        "status": "completed",
        "completedOn": "2026-12-09",
        "completedUnits": 2,
        "liveActuals": {
          "status": "completed",
          "completedOn": "2026-12-09",
          "completedUnits": 2
        },
        "startDate": "2026-12-07",
        "dueDate": "2026-12-08",
        "originalEstimateDays": 2,
        "remainingEstimateDays": 0,
        "policy": "movable",
        "allocatedDays": {
          "2026-12-07": 1,
          "2026-12-08": 1
        }
      },
      {
        "id": "a63014bb-0110-416e-9882-55d5ccb9905b",
        "code": "CE-GEO-04",
        "title": "Shear Strength of Soils",
        "goalId": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "kind": "study",
        "status": "pending",
        "completedOn": null,
        "completedUnits": 0,
        "liveActuals": {
          "status": "pending",
          "completedOn": null,
          "completedUnits": 0
        },
        "startDate": "2026-12-09",
        "dueDate": "2026-12-12",
        "originalEstimateDays": 4,
        "remainingEstimateDays": 4,
        "policy": "movable",
        "allocatedDays": {
          "2026-12-09": 1,
          "2026-12-10": 1,
          "2026-12-11": 1,
          "2026-12-12": 1
        }
      },
      {
        "id": "2f56aad4-13d4-428d-9a82-09b114eb9292",
        "code": "CE-GEO-05",
        "title": "Compaction of Soils",
        "goalId": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "kind": "study",
        "status": "completed",
        "completedOn": "2026-12-16",
        "completedUnits": 0,
        "liveActuals": {
          "status": "completed",
          "completedOn": "2026-12-16",
          "completedUnits": 0
        },
        "startDate": "2026-12-16",
        "dueDate": "2026-12-16",
        "originalEstimateDays": 1,
        "remainingEstimateDays": 1,
        "policy": "movable",
        "allocatedDays": {
          "2026-12-16": 1
        }
      },
      {
        "id": "ef23d2e5-24d8-4c96-83f9-69b8829a313a",
        "code": "CE-GEO-05-REV1",
        "title": "Revise Compaction of Soils",
        "goalId": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "kind": "revision",
        "status": "pending",
        "completedOn": null,
        "completedUnits": 0,
        "liveActuals": {
          "status": "pending",
          "completedOn": null,
          "completedUnits": 0
        },
        "startDate": null,
        "dueDate": null,
        "originalEstimateDays": null,
        "remainingEstimateDays": null,
        "policy": null,
        "allocatedDays": {}
      },
      {
        "id": "8a1df141-c888-4147-b076-8aac2632b0d8",
        "code": "DSA-DBMS",
        "title": "DBMS Core Companion",
        "goalId": "e69b0b6b-0c03-4893-ba3b-2b48cc7694c5",
        "kind": "study",
        "status": "pending",
        "completedOn": null,
        "completedUnits": 0,
        "liveActuals": {
          "status": "pending",
          "completedOn": null,
          "completedUnits": 0
        },
        "startDate": "2026-12-18",
        "dueDate": "2026-12-18",
        "originalEstimateDays": 0.5,
        "remainingEstimateDays": 0.5,
        "policy": "movable",
        "allocatedDays": {
          "2026-12-18": 0.5
        }
      }
    ],
    "dependencies": [
      {
        "predecessorCode": "CE-GEO-03",
        "successorCode": "CE-GEO-04"
      }
    ],
    "capacities": [
      {
        "date": "2026-12-07",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-08",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-09",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-10",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-11",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-12",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-13",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-14",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-15",
        "capacityUnits": 1,
        "purpose": "contingency",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-16",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-17",
        "capacityUnits": 1,
        "purpose": "protected_revision",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-18",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-19",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      }
    ]
  },
  "planCurrent": {
    "version": {
      "id": "7adadaea-68c3-4073-8d7c-ced9a0de84db",
      "versionNumber": 2,
      "kind": "approved",
      "parentVersionId": "d0251ddc-898b-4a2a-a6ce-325b017e49b2",
      "isCurrent": true,
      "approvalReason": "Absorb Dec 9 delay using Dec 15 contingency day",
      "approvedAt": "2026-12-06T19:14:16.790Z"
    },
    "goals": [
      {
        "id": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "workspace": "ce",
        "title": "Geotech Syllabus Finish",
        "outcome": "initial_syllabus",
        "targetDate": "2026-12-20",
        "isProtected": true,
        "successCriteria": null,
        "createdAt": "2026-12-06T19:14:16.735Z"
      },
      {
        "id": "e69b0b6b-0c03-4893-ba3b-2b48cc7694c5",
        "workspace": "placement",
        "title": "Striver 4-Month Readiness",
        "outcome": "dsa_4m",
        "targetDate": "2027-02-01",
        "isProtected": false,
        "successCriteria": null,
        "createdAt": "2026-12-06T19:14:16.735Z"
      }
    ],
    "milestones": [
      {
        "id": "12fabb86-a272-4a87-992e-efbbb0911253",
        "code": "CE-GEO-03",
        "title": "Index Properties",
        "goalId": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "kind": "study",
        "status": "completed",
        "completedOn": "2026-12-09",
        "completedUnits": 2,
        "liveActuals": {
          "status": "completed",
          "completedOn": "2026-12-09",
          "completedUnits": 2
        },
        "startDate": "2026-12-07",
        "dueDate": "2026-12-09",
        "originalEstimateDays": 2,
        "remainingEstimateDays": 0,
        "policy": "movable",
        "allocatedDays": {
          "2026-12-07": 1,
          "2026-12-08": 1
        }
      },
      {
        "id": "a63014bb-0110-416e-9882-55d5ccb9905b",
        "code": "CE-GEO-04",
        "title": "Shear Strength of Soils",
        "goalId": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "kind": "study",
        "status": "pending",
        "completedOn": null,
        "completedUnits": 0,
        "liveActuals": {
          "status": "pending",
          "completedOn": null,
          "completedUnits": 0
        },
        "startDate": "2026-12-10",
        "dueDate": "2026-12-13",
        "originalEstimateDays": 4,
        "remainingEstimateDays": 4,
        "policy": "movable",
        "allocatedDays": {
          "2026-12-10": 1,
          "2026-12-11": 1,
          "2026-12-12": 1,
          "2026-12-13": 1
        }
      },
      {
        "id": "2f56aad4-13d4-428d-9a82-09b114eb9292",
        "code": "CE-GEO-05",
        "title": "Compaction of Soils",
        "goalId": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "kind": "study",
        "status": "completed",
        "completedOn": "2026-12-16",
        "completedUnits": 0,
        "liveActuals": {
          "status": "completed",
          "completedOn": "2026-12-16",
          "completedUnits": 0
        },
        "startDate": "2026-12-16",
        "dueDate": "2026-12-16",
        "originalEstimateDays": 1,
        "remainingEstimateDays": 0,
        "policy": "movable",
        "allocatedDays": {
          "2026-12-16": 1
        }
      },
      {
        "id": "ef23d2e5-24d8-4c96-83f9-69b8829a313a",
        "code": "CE-GEO-05-REV1",
        "title": "Revise Compaction of Soils",
        "goalId": "e77fc9c1-955b-4062-a341-df1fe92b28a6",
        "kind": "revision",
        "status": "pending",
        "completedOn": null,
        "completedUnits": 0,
        "liveActuals": {
          "status": "pending",
          "completedOn": null,
          "completedUnits": 0
        },
        "startDate": null,
        "dueDate": null,
        "originalEstimateDays": null,
        "remainingEstimateDays": null,
        "policy": null,
        "allocatedDays": {}
      },
      {
        "id": "8a1df141-c888-4147-b076-8aac2632b0d8",
        "code": "DSA-DBMS",
        "title": "DBMS Core Companion",
        "goalId": "e69b0b6b-0c03-4893-ba3b-2b48cc7694c5",
        "kind": "study",
        "status": "pending",
        "completedOn": null,
        "completedUnits": 0,
        "liveActuals": {
          "status": "pending",
          "completedOn": null,
          "completedUnits": 0
        },
        "startDate": "2026-12-18",
        "dueDate": "2026-12-18",
        "originalEstimateDays": 0.5,
        "remainingEstimateDays": 0.5,
        "policy": "movable",
        "allocatedDays": {
          "2026-12-18": 0.5
        }
      }
    ],
    "dependencies": [
      {
        "predecessorCode": "CE-GEO-03",
        "successorCode": "CE-GEO-04"
      }
    ],
    "capacities": [
      {
        "date": "2026-12-07",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-08",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-09",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-10",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-11",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-12",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-13",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-14",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-15",
        "capacityUnits": 1,
        "purpose": "contingency",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-16",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-17",
        "capacityUnits": 1,
        "purpose": "protected_revision",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-18",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      },
      {
        "date": "2026-12-19",
        "capacityUnits": 1,
        "purpose": "study",
        "consumedAsContingency": false
      }
    ]
  },
  "planCompare": {
    "baseVersionNumber": 1,
    "currentVersionNumber": 2,
    "consumedContingencyDates": [],
    "milestones": [
      {
        "milestoneId": "12fabb86-a272-4a87-992e-efbbb0911253",
        "code": "CE-GEO-03",
        "title": "Index Properties",
        "status": "completed",
        "agreedDeadline": "2026-12-08",
        "completedOn": "2026-12-09",
        "completedLate": true,
        "daysLate": 1,
        "postponementCount": 0,
        "wasPostponed": false,
        "base": {
          "startDate": "2026-12-07",
          "dueDate": "2026-12-08",
          "estimateDays": 2
        },
        "current": {
          "startDate": "2026-12-07",
          "dueDate": "2026-12-09",
          "remainingEstimateDays": 0
        },
        "moved": true
      },
      {
        "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
        "code": "CE-GEO-04",
        "title": "Shear Strength of Soils",
        "status": "pending",
        "agreedDeadline": "2026-12-12",
        "completedOn": null,
        "completedLate": false,
        "daysLate": 0,
        "postponementCount": 0,
        "wasPostponed": false,
        "base": {
          "startDate": "2026-12-09",
          "dueDate": "2026-12-12",
          "estimateDays": 4
        },
        "current": {
          "startDate": "2026-12-10",
          "dueDate": "2026-12-13",
          "remainingEstimateDays": 4
        },
        "moved": true
      },
      {
        "milestoneId": "2f56aad4-13d4-428d-9a82-09b114eb9292",
        "code": "CE-GEO-05",
        "title": "Compaction of Soils",
        "status": "completed",
        "agreedDeadline": "2026-12-16",
        "completedOn": "2026-12-16",
        "completedLate": false,
        "daysLate": 0,
        "postponementCount": 0,
        "wasPostponed": false,
        "base": {
          "startDate": "2026-12-16",
          "dueDate": "2026-12-16",
          "estimateDays": 1
        },
        "current": {
          "startDate": "2026-12-16",
          "dueDate": "2026-12-16",
          "remainingEstimateDays": 0
        },
        "moved": false
      },
      {
        "milestoneId": "ef23d2e5-24d8-4c96-83f9-69b8829a313a",
        "code": "CE-GEO-05-REV1",
        "title": "Revise Compaction of Soils",
        "status": "pending",
        "agreedDeadline": null,
        "completedOn": null,
        "completedLate": false,
        "daysLate": 0,
        "postponementCount": 0,
        "wasPostponed": false,
        "base": null,
        "current": null,
        "moved": false
      },
      {
        "milestoneId": "8a1df141-c888-4147-b076-8aac2632b0d8",
        "code": "DSA-DBMS",
        "title": "DBMS Core Companion",
        "status": "pending",
        "agreedDeadline": "2026-12-18",
        "completedOn": null,
        "completedLate": false,
        "daysLate": 0,
        "postponementCount": 0,
        "wasPostponed": false,
        "base": {
          "startDate": "2026-12-18",
          "dueDate": "2026-12-18",
          "estimateDays": 0.5
        },
        "current": {
          "startDate": "2026-12-18",
          "dueDate": "2026-12-18",
          "remainingEstimateDays": 0.5
        },
        "moved": false
      }
    ]
  },
  "calendarAll": {
    "planVersionId": "7adadaea-68c3-4073-8d7c-ced9a0de84db",
    "versionNumber": 2,
    "from": "2026-12-07",
    "to": "2026-12-19",
    "days": [
      {
        "date": "2026-12-07",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "12fabb86-a272-4a87-992e-efbbb0911253",
            "code": "CE-GEO-03",
            "title": "Index Properties",
            "status": "completed",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-08",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "12fabb86-a272-4a87-992e-efbbb0911253",
            "code": "CE-GEO-03",
            "title": "Index Properties",
            "status": "completed",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-09",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      },
      {
        "date": "2026-12-10",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
            "code": "CE-GEO-04",
            "title": "Shear Strength of Soils",
            "status": "pending",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-11",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
            "code": "CE-GEO-04",
            "title": "Shear Strength of Soils",
            "status": "pending",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-12",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
            "code": "CE-GEO-04",
            "title": "Shear Strength of Soils",
            "status": "pending",
            "allocatedUnits": 1
          }
        ],
        "socialItems": [
          {
            "planId": "0fa5b02a-5e27-4e79-9727-ccc453a08441",
            "personId": "964ad2d4-8670-4ebc-b7e5-009356148c54",
            "personName": "Isha",
            "kind": "promise",
            "label": "Follow-up due",
            "description": "Share soil mechanics notes"
          }
        ]
      },
      {
        "date": "2026-12-13",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
            "code": "CE-GEO-04",
            "title": "Shear Strength of Soils",
            "status": "pending",
            "allocatedUnits": 1
          }
        ],
        "socialItems": [
          {
            "planId": "764ca563-65f9-4aa1-a3ca-99c4ff6aabbf",
            "personId": "3afd911f-961b-4065-b145-a34c0404457c",
            "personName": "Rhea",
            "kind": "confirmed",
            "label": "Confirmed plan",
            "description": "Sunday lunch"
          }
        ]
      },
      {
        "date": "2026-12-14",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      },
      {
        "date": "2026-12-15",
        "purpose": "contingency",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      },
      {
        "date": "2026-12-16",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "2f56aad4-13d4-428d-9a82-09b114eb9292",
            "code": "CE-GEO-05",
            "title": "Compaction of Soils",
            "status": "completed",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-17",
        "purpose": "protected_revision",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      },
      {
        "date": "2026-12-18",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0.5,
        "remainingUnits": 0.5,
        "items": [
          {
            "milestoneId": "8a1df141-c888-4147-b076-8aac2632b0d8",
            "code": "DSA-DBMS",
            "title": "DBMS Core Companion",
            "status": "pending",
            "allocatedUnits": 0.5
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-19",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      }
    ]
  },
  "calendarCe": {
    "planVersionId": "7adadaea-68c3-4073-8d7c-ced9a0de84db",
    "versionNumber": 2,
    "from": "2026-12-07",
    "to": "2026-12-19",
    "days": [
      {
        "date": "2026-12-07",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "12fabb86-a272-4a87-992e-efbbb0911253",
            "code": "CE-GEO-03",
            "title": "Index Properties",
            "status": "completed",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-08",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "12fabb86-a272-4a87-992e-efbbb0911253",
            "code": "CE-GEO-03",
            "title": "Index Properties",
            "status": "completed",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-09",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      },
      {
        "date": "2026-12-10",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
            "code": "CE-GEO-04",
            "title": "Shear Strength of Soils",
            "status": "pending",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-11",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
            "code": "CE-GEO-04",
            "title": "Shear Strength of Soils",
            "status": "pending",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-12",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
            "code": "CE-GEO-04",
            "title": "Shear Strength of Soils",
            "status": "pending",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-13",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
            "code": "CE-GEO-04",
            "title": "Shear Strength of Soils",
            "status": "pending",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-14",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      },
      {
        "date": "2026-12-15",
        "purpose": "contingency",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      },
      {
        "date": "2026-12-16",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 1,
        "remainingUnits": 0,
        "items": [
          {
            "milestoneId": "2f56aad4-13d4-428d-9a82-09b114eb9292",
            "code": "CE-GEO-05",
            "title": "Compaction of Soils",
            "status": "completed",
            "allocatedUnits": 1
          }
        ],
        "socialItems": []
      },
      {
        "date": "2026-12-17",
        "purpose": "protected_revision",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      },
      {
        "date": "2026-12-18",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      },
      {
        "date": "2026-12-19",
        "purpose": "study",
        "consumedAsContingency": false,
        "capacityUnits": 1,
        "usedUnits": 0,
        "remainingUnits": 1,
        "items": [],
        "socialItems": []
      }
    ]
  },
  "ceHome": {
    "currentChapter": {
      "id": "5bcf113b-9c75-41d0-8c0c-65ddfa3e51e4",
      "code": "CE-GEO-04",
      "title": "Shear Strength of Soils",
      "subject": "Geotechnical Engineering",
      "approvedDeadline": "2026-12-13",
      "nextAction": "Soil Workbook: Q18",
      "manualConfidence": 4
    },
    "levels": [
      {
        "level": "syllabus_completion",
        "label": "Initial Syllabus",
        "status": "in_progress",
        "basis": "1/2 chapter(s) completed first pass.",
        "progressPercent": 50
      },
      {
        "level": "first_revision",
        "label": "First Revision",
        "status": "insufficient_evidence",
        "basis": "insufficient evidence: no completed first revision yet.",
        "progressPercent": 0
      },
      {
        "level": "ssc_je",
        "label": "SSC JE Readiness",
        "status": "insufficient_evidence",
        "basis": "insufficient evidence: no timed SSC JE Readiness mock assessments recorded.",
        "progressPercent": null
      },
      {
        "level": "gate_psu",
        "label": "GATE/PSU Readiness",
        "status": "insufficient_evidence",
        "basis": "insufficient evidence: no timed GATE/PSU Readiness mock assessments recorded.",
        "progressPercent": null
      },
      {
        "level": "ese",
        "label": "UPSC ESE Readiness",
        "status": "insufficient_evidence",
        "basis": "insufficient evidence: no timed UPSC ESE Readiness mock assessments recorded.",
        "progressPercent": null
      }
    ]
  },
  "ceChapters": [
    {
      "id": "5bcf113b-9c75-41d0-8c0c-65ddfa3e51e4",
      "subject": "Geotechnical Engineering",
      "subjectCategory": "technical",
      "chapterOrder": 4,
      "code": "CE-GEO-04",
      "title": "Shear Strength of Soils",
      "syllabusScope": "Mohr-Coulomb failure envelope, triaxial & direct shear tests",
      "sourceReference": "Development fixture (not official curriculum)",
      "isVerifiedCurriculum": false,
      "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
      "approvedDeadline": "2026-12-13",
      "currentPass": 1,
      "firstPassCompletedOn": null,
      "manualConfidence": 4,
      "nextAction": "Soil Workbook: Q18",
      "pendingRevisionCount": 0
    },
    {
      "id": "429688f4-d137-4707-9383-916b0652f85f",
      "subject": "Geotechnical Engineering",
      "subjectCategory": "technical",
      "chapterOrder": 5,
      "code": "CE-GEO-05",
      "title": "Compaction of Soils",
      "syllabusScope": "Standard & modified Proctor tests, OMC & MDD",
      "sourceReference": "Development fixture (not official curriculum)",
      "isVerifiedCurriculum": false,
      "milestoneId": "2f56aad4-13d4-428d-9a82-09b114eb9292",
      "approvedDeadline": "2026-12-16",
      "currentPass": 1,
      "firstPassCompletedOn": "2026-12-16",
      "manualConfidence": null,
      "nextAction": "Approve revision (2026-12-19)",
      "pendingRevisionCount": 1
    }
  ],
  "ceChapter4Detail": {
    "id": "5bcf113b-9c75-41d0-8c0c-65ddfa3e51e4",
    "subject": "Geotechnical Engineering",
    "subjectCategory": "technical",
    "chapterOrder": 4,
    "code": "CE-GEO-04",
    "title": "Shear Strength of Soils",
    "syllabusScope": "Mohr-Coulomb failure envelope, triaxial & direct shear tests",
    "sourceReference": "Development fixture (not official curriculum)",
    "isVerifiedCurriculum": false,
    "milestoneId": "a63014bb-0110-416e-9882-55d5ccb9905b",
    "approvedDeadline": "2026-12-13",
    "currentPass": 1,
    "firstPassCompletedOn": null,
    "manualConfidence": 4,
    "nextAction": "Soil Workbook: Q18",
    "pendingRevisionCount": 0,
    "assignments": [
      {
        "id": "e49978b9-7e29-4991-8067-e8dda1778e6e",
        "passNumber": 1,
        "kind": "lectures",
        "resourceName": "Geotech Lectures",
        "itemRange": "L1-L4",
        "targetCount": 4,
        "completedCount": 4,
        "bookmark": "Completed",
        "nextSequentialItem": null,
        "flaggedItems": [],
        "milestoneId": null,
        "approvedDeadline": null
      },
      {
        "id": "b07e1fd4-423f-4992-a8ff-7864b4e8f2e3",
        "passNumber": 1,
        "kind": "workbook",
        "resourceName": "Soil Workbook",
        "itemRange": "Q1-Q25",
        "targetCount": 25,
        "completedCount": 17,
        "bookmark": "Q18",
        "nextSequentialItem": "Q18",
        "flaggedItems": [
          "Q16"
        ],
        "milestoneId": null,
        "approvedDeadline": null
      }
    ],
    "revisions": [],
    "sessions": [
      {
        "id": "07c4feae-7b25-4948-9a38-3ba5b04599db",
        "actualDate": "2026-12-10",
        "recordedAt": "2026-12-06T19:14:16.835Z",
        "manualConfidence": 4,
        "note": "Finished L4 and solved workbook set",
        "items": [
          {
            "id": "8d3b3b8c-5cd8-4609-a517-22be75efe39e",
            "sessionId": "07c4feae-7b25-4948-9a38-3ba5b04599db",
            "assignmentId": "e49978b9-7e29-4991-8067-e8dda1778e6e",
            "progressEntryId": null,
            "inputMode": "delta",
            "quantityDelta": 1,
            "bookmark": "Completed",
            "flaggedItems": [],
            "createdAt": "2026-12-06T19:14:16.835Z"
          },
          {
            "id": "84937724-5c06-40a5-b653-543c0db93712",
            "sessionId": "07c4feae-7b25-4948-9a38-3ba5b04599db",
            "assignmentId": "b07e1fd4-423f-4992-a8ff-7864b4e8f2e3",
            "progressEntryId": null,
            "inputMode": "delta",
            "quantityDelta": 4,
            "bookmark": "Q18",
            "flaggedItems": [
              "Q16"
            ],
            "createdAt": "2026-12-06T19:14:16.835Z"
          }
        ]
      }
    ]
  },
  "ceChapter5Detail": {
    "id": "429688f4-d137-4707-9383-916b0652f85f",
    "subject": "Geotechnical Engineering",
    "subjectCategory": "technical",
    "chapterOrder": 5,
    "code": "CE-GEO-05",
    "title": "Compaction of Soils",
    "syllabusScope": "Standard & modified Proctor tests, OMC & MDD",
    "sourceReference": "Development fixture (not official curriculum)",
    "isVerifiedCurriculum": false,
    "milestoneId": "2f56aad4-13d4-428d-9a82-09b114eb9292",
    "approvedDeadline": "2026-12-16",
    "currentPass": 1,
    "firstPassCompletedOn": "2026-12-16",
    "manualConfidence": null,
    "nextAction": "Approve revision (2026-12-19)",
    "pendingRevisionCount": 1,
    "assignments": [
      {
        "id": "0989e04c-3f37-41da-8bb6-c1e0cb1378ab",
        "passNumber": 1,
        "kind": "workbook",
        "resourceName": "Compaction Workbook",
        "itemRange": null,
        "targetCount": 10,
        "completedCount": 10,
        "bookmark": null,
        "nextSequentialItem": null,
        "flaggedItems": [],
        "milestoneId": null,
        "approvedDeadline": null
      }
    ],
    "revisions": [
      {
        "id": "38e487f3-1059-4337-b3c7-75af280b5a64",
        "revisionNumber": 1,
        "suggestedDate": "2026-12-19",
        "approvedDate": null,
        "milestoneId": "ef23d2e5-24d8-4c96-83f9-69b8829a313a",
        "proposalId": "43aa536a-1423-4aab-ab76-49b5fc9152bc",
        "status": "pending",
        "policyBasis": "Configurable +3d interval from actual finish 2026-12-16; earliest usable date 2026-12-19."
      }
    ],
    "sessions": []
  },
  "ceReadiness": {
    "levels": [
      {
        "level": "syllabus_completion",
        "label": "Initial Syllabus",
        "status": "in_progress",
        "basis": "1/2 chapter(s) completed first pass.",
        "progressPercent": 50
      },
      {
        "level": "first_revision",
        "label": "First Revision",
        "status": "insufficient_evidence",
        "basis": "insufficient evidence: no completed first revision yet.",
        "progressPercent": 0
      },
      {
        "level": "ssc_je",
        "label": "SSC JE Readiness",
        "status": "insufficient_evidence",
        "basis": "insufficient evidence: no timed SSC JE Readiness mock assessments recorded.",
        "progressPercent": null
      },
      {
        "level": "gate_psu",
        "label": "GATE/PSU Readiness",
        "status": "insufficient_evidence",
        "basis": "insufficient evidence: no timed GATE/PSU Readiness mock assessments recorded.",
        "progressPercent": null
      },
      {
        "level": "ese",
        "label": "UPSC ESE Readiness",
        "status": "insufficient_evidence",
        "basis": "insufficient evidence: no timed UPSC ESE Readiness mock assessments recorded.",
        "progressPercent": null
      }
    ]
  },
  "placementSummary": {
    "sheetId": "ece15d16-dac1-4970-a272-8fda3527ac4f",
    "code": "striver-demo-50",
    "title": "Striver SDE Sheet (Demo Fixture)",
    "asOfDate": "2026-12-28",
    "targetDate": "2027-02-01",
    "totalProblems": 50,
    "uniqueSolvedCount": 20,
    "remainingProblems": 30,
    "qualifyingRevisitCount": 0,
    "qualifyingTimedSetCount": 0,
    "totalAttemptsCount": 20,
    "interviewReadiness": "insufficient_evidence",
    "nextProblem": {
      "problemCode": "STR-21",
      "section": "Arrays & Hashing",
      "title": "Striver Problem 21",
      "sourceUrl": "https://example.com/striver/21"
    },
    "paceWindowDays": 28,
    "recentPacePerWeek": 5,
    "requiredPacePerWeek": 6,
    "estimatedWeeksToFinish": 6,
    "estimatedFinishDate": "2027-02-08",
    "forecastStatus": "projected",
    "nextCompanionMilestone": {
      "id": "8a1df141-c888-4147-b076-8aac2632b0d8",
      "code": "DSA-DBMS",
      "title": "DBMS Core Companion",
      "status": "pending"
    }
  },
  "socialPeopleByWeek": {
    "from": "2026-12-07",
    "to": "2026-12-14",
    "privacy": false,
    "people": [
      {
        "personId": "964ad2d4-8670-4ebc-b7e5-009356148c54",
        "name": "Isha",
        "stage": "friend",
        "rating": 4,
        "pinnedToHome": false,
        "dueFollowUpCount": 1,
        "unscheduled": [],
        "days": [
          {
            "date": "2026-12-12",
            "items": [
              {
                "id": "0fa5b02a-5e27-4e79-9727-ccc453a08441",
                "kind": "promise",
                "description": "Share soil mechanics notes"
              }
            ]
          },
          {
            "date": "2026-12-13",
            "items": [
              {
                "id": "72cd80ca-0bfc-407b-ba05-b0c895d8e56f",
                "kind": "tentative",
                "description": "Sunday walk"
              }
            ]
          }
        ]
      },
      {
        "personId": "3afd911f-961b-4065-b145-a34c0404457c",
        "name": "Rhea",
        "stage": "close",
        "rating": 5,
        "pinnedToHome": true,
        "dueFollowUpCount": 0,
        "unscheduled": [
          {
            "id": "ab163d83-7be3-46fa-a923-59d0d122b57b",
            "kind": "idea",
            "description": "Visit science museum"
          }
        ],
        "days": [
          {
            "date": "2026-12-13",
            "items": [
              {
                "id": "764ca563-65f9-4aa1-a3ca-99c4ff6aabbf",
                "kind": "confirmed",
                "description": "Sunday lunch"
              }
            ]
          }
        ]
      }
    ]
  },
  "socialHome": {
    "privacy": false,
    "pinnedPerson": {
      "id": "3afd911f-961b-4065-b145-a34c0404457c",
      "name": "Rhea",
      "stage": "close",
      "rating": 5
    },
    "openFollowUpCount": 1,
    "nextConfirmedPlan": {
      "id": "764ca563-65f9-4aa1-a3ca-99c4ff6aabbf",
      "scheduledDate": "2026-12-13",
      "description": "Sunday lunch"
    }
  },
  "weeklyReview": {
    "cached": false,
    "id": "c71c1d49-cfd5-432f-8722-a6c574088ba3",
    "calculatedAt": "2026-12-07T04:30:00.000Z",
    "proseStatus": "deterministic_only",
    "proseBriefing": null,
    "previousBriefing": null,
    "weekStart": "2026-12-07",
    "asOfDate": "2026-12-07",
    "privacy": false,
    "planVersionNumber": 2,
    "ce": {
      "verdict": "on_track",
      "chapterProgress": {
        "totalChapters": 2,
        "firstPassCompleted": 1
      },
      "forecastSyllabusFinish": "2026-12-16",
      "protectedTargetDate": "2026-12-20",
      "revisionRunwayDays": 4,
      "readinessLevels": [
        {
          "level": "syllabus_completion",
          "label": "Initial Syllabus",
          "status": "in_progress",
          "basis": "1/2 chapter(s) completed first pass.",
          "progressPercent": 50
        },
        {
          "level": "first_revision",
          "label": "First Revision",
          "status": "insufficient_evidence",
          "basis": "insufficient evidence: no completed first revision yet.",
          "progressPercent": 0
        },
        {
          "level": "ssc_je",
          "label": "SSC JE Readiness",
          "status": "insufficient_evidence",
          "basis": "insufficient evidence: no timed SSC JE Readiness mock assessments recorded.",
          "progressPercent": null
        },
        {
          "level": "gate_psu",
          "label": "GATE/PSU Readiness",
          "status": "insufficient_evidence",
          "basis": "insufficient evidence: no timed GATE/PSU Readiness mock assessments recorded.",
          "progressPercent": null
        },
        {
          "level": "ese",
          "label": "UPSC ESE Readiness",
          "status": "insufficient_evidence",
          "basis": "insufficient evidence: no timed UPSC ESE Readiness mock assessments recorded.",
          "progressPercent": null
        }
      ],
      "nextMilestone": {
        "id": "a63014bb-0110-416e-9882-55d5ccb9905b",
        "code": "CE-GEO-04",
        "title": "Shear Strength of Soils",
        "dueDate": "2026-12-13"
      }
    },
    "placement": {
      "verdict": "on_track",
      "targetDate": "2027-02-01",
      "uniqueSolvedCount": 10,
      "totalProblems": 50,
      "recentPacePerWeek": 10,
      "requiredPacePerWeek": 5,
      "estimatedFinishDate": "2027-01-04",
      "forecastStatus": "projected",
      "nextMilestone": {
        "id": "8a1df141-c888-4147-b076-8aac2632b0d8",
        "code": "DSA-DBMS",
        "title": "DBMS Core Companion",
        "status": "pending"
      }
    },
    "social": {
      "verdict": "active",
      "openPromisesCount": 1,
      "waitingForReplyCount": 0,
      "confirmedPlansCount": 1,
      "confirmedPlans": [
        {
          "id": "764ca563-65f9-4aa1-a3ca-99c4ff6aabbf",
          "scheduledDate": "2026-12-13",
          "personName": "Rhea",
          "description": "Sunday lunch"
        }
      ]
    },
    "overall": {
      "usableSlackDays": 1,
      "stillOpenOverdue": [],
      "completedLate": [],
      "deliberatelyPostponedCount": 0,
      "nextDecision": "Review and approve pending revision for CE-GEO-05."
    }
  },
  "hagenAlreadyFree": {
    "idempotent": false,
    "run": {
      "id": "61d8fce9-8ad8-4a55-9b6e-051cdeef1602",
      "trigger": "free_text",
      "originalRequest": "Can I keep Thursday 2026-12-10 free?",
      "contextCutoff": "2026-12-07",
      "inputVersion": 2,
      "parentRunId": null,
      "status": "queued",
      "lastStep": "accepted",
      "attemptCount": 0,
      "repairAttempts": 0,
      "nextRetryAt": null,
      "errorCategory": null,
      "sanitizedError": null,
      "model": null,
      "tokenUsage": null,
      "validatedOutput": null,
      "createdAt": "2026-12-06T19:14:17.040Z",
      "updatedAt": "2026-12-06T19:14:17.040Z"
    },
    "proposals": []
  },
  "hagenFriday": {
    "idempotent": false,
    "run": {
      "id": "f68d11bb-8e51-4831-869f-c2fb2a7782e3",
      "trigger": "free_text",
      "originalRequest": "Can I keep Friday free?",
      "contextCutoff": "2026-12-07",
      "inputVersion": 2,
      "parentRunId": null,
      "status": "queued",
      "lastStep": "accepted",
      "attemptCount": 0,
      "repairAttempts": 0,
      "nextRetryAt": null,
      "errorCategory": null,
      "sanitizedError": null,
      "model": null,
      "tokenUsage": null,
      "validatedOutput": null,
      "createdAt": "2026-12-06T19:14:17.068Z",
      "updatedAt": "2026-12-06T19:14:17.068Z"
    },
    "proposals": []
  },
  "protectedTargetAtRiskExample": {
    "ok": false,
    "milestones": [
      {
        "milestoneId": "m-risk",
        "code": "CE-RISK",
        "startDate": "2026-12-10",
        "dueDate": "2026-12-12",
        "remainingEstimateDays": 3,
        "allocatedDays": {
          "2026-12-10": 1,
          "2026-12-11": 1,
          "2026-12-12": 1
        },
        "moved": true
      }
    ],
    "consumedContingencyDates": [],
    "bufferDaysConsumed": 0,
    "remainingBufferDays": 0,
    "conflicts": [
      {
        "type": "protected_goal_threatened",
        "goalId": "g-prot",
        "runwayLostDays": 1,
        "message": "Protected goal \"Protected Syllabus Target\" (2026-12-11) is threatened by 1 day(s) (projected finish 2026-12-12)."
      }
    ]
  }
};
