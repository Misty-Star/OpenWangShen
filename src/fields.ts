export function norm(s: string) {
  return s
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\s*＊:：]/g, "");
}
const groups = new Map(
  Object.entries({
    教育背景: "教育经历",
    基本信息: "个人信息",
  }),
);
const aliases = new Map(
  Object.entries({
    毕业院校: "学校",
    学校名称: "学校",
    就读院校: "学校",
    手机号码: "手机号",
    电子邮件: "邮箱",
    电子邮箱: "邮箱",
  }),
);
export const group = (s: string) => groups.get(norm(s)) ?? norm(s);
export const label = (s: string) => aliases.get(norm(s)) ?? norm(s);

type Kind = { sections: string[]; fields: Record<string, string[]> };
export const schema: Record<string, Kind> = {
  person: {
    sections: ["个人信息"],
    fields: {
      name: ["姓名"],
      学习形式: ["学习形式", "受教育类型"],
      已获得offer数: ["已获得offer数", "已获得几份其他公司offer"],
      email: ["邮箱", "电子邮箱", "电子邮件"],
      phone: ["手机号", "手机号码"],
      birth_date: ["出生日期", "出生时间"],
      graduation_date: ["毕业时间", "毕业日期"],
      degree: ["最高学历"],
    },
  },
  employment: {
    sections: ["工作经历", "实习经历"],
    fields: {
      organization: ["公司名称", "单位名称", "实习单位"],
      employment_type: ["工作类型"],
      role: ["职务", "职位名称"],
      description: ["工作描述", "实习内容", "工作职责"],
      start_date: ["开始时间", "工作开始时间", "入职日期", "入职时间"],
      end_date: ["结束时间", "工作结束时间", "离职日期", "离职时间"],
      location: ["工作地点"],
    },
  },
  education: {
    sections: ["教育经历"],
    fields: {
      学习形式: ["学习形式", "受教育类型"],
      school: ["学校", "毕业院校", "学校名称", "就读院校"],
      degree: ["学历"],
      major: ["专业", "专业名称"],
      gpa: [
        "绩点",
        "GPA",
        "成绩(GPA)",
        "平均绩点",
        "平均学分绩点",
        "绩点(如3.7/5.0)",
      ],
      start_date: ["开始时间", "入学日期", "入学时间"],
      end_date: ["结束时间", "毕业日期", "毕业时间"],
    },
  },
  语言能力: {
    sections: ["语言能力", "外语能力", "语言水平"],
    fields: {
      语言类型: ["语言类型", "语言类型(语种)", "语种", "外语语种"],
      掌握程度: ["掌握程度", "熟练程度", "外语水平", "语言水平"],
    },
  },
  skill: {
    sections: [
      "技能",
      "专业技能",
      "IT技能",
      "技能特长",
      "专业能力",
      "技术栈",
    ],
    fields: {
      name: ["技能名称", "技能", "技能类别", "技能类型", "名称", "技术名称"],
      level: [
        "熟练程度",
        "掌握程度",
        "技能掌握程度",
        "技能水平",
        "熟练度",
        "水平",
      ],
    },
  },
  certificate: {
    sections: [
      "资格证书",
      "证书",
      "职业资格",
      "专业证书",
      "技能证书",
      "证书信息",
    ],
    fields: {
      name: ["证书名称", "资格证书", "证书", "名称", "获得证书"],
      issue_date: [
        "获得时间",
        "获证时间",
        "发证时间",
        "获得日期",
        "发证日期",
        "取得时间",
      ],
    },
  },
  award: {
    sections: ["奖励荣誉", "获奖情况", "获奖经历"],
    fields: {
      name: ["奖励名称", "获奖项", "奖项名称", "获奖名称"],
      award_date: ["获奖时间", "获奖日期"],
    },
  },
  family: {
    sections: ["家庭成员", "家庭情况", "家庭信息", "家庭成员信息", "家庭关系"],
    fields: {
      name: ["姓名", "成员姓名", "家庭成员姓名", "亲属姓名"],
      relationship: [
        "关系",
        "称谓",
        "与本人关系",
        "与我的关系",
        "家庭关系",
        "亲属关系",
      ],
      organization: [
        "工作单位",
        "工作单位及部门",
        "现工作单位",
        "单位",
        "单位名称",
        "所在单位",
      ],
      role: ["职务", "职位", "担任职务", "职业"],
      phone: ["联系电话", "联系方式", "手机号码", "手机号", "电话"],
    },
  },
  campus: {
    sections: [
      "校园经历",
      "在校经历",
      "校内经历",
      "校园活动",
      "校内活动",
      "在校实践",
      "学生工作",
      "校园活动经历",
      "在校活动",
      "学生会/社团活动",
      "学生会及社团活动",
      "社团活动",
      "社团经历",
    ],
    fields: {
      organization: [
        "组织名称",
        "社团名称",
        "组织",
        "社团",
        "组织/社团",
        "所属组织",
        "所属社团",
        "机构名称",
        "活动名称",
        "学校组织",
        "部门",
        "组织/团体名称",
        "组织/团队名称",
        "组织或团体名称",
      ],
      role: [
        "职务",
        "职位",
        "角色",
        "担任职务",
        "担任角色",
        "所任职务",
        "社团职务",
        "职务名称",
      ],
      description: [
        "活动描述",
        "经历描述",
        "工作内容",
        "活动内容",
        "职责描述",
        "描述",
        "职责和成就",
        "职责和业绩",
      ],
      start_date: ["开始时间", "开始日期"],
      end_date: ["结束时间", "结束日期"],
    },
  },
  project: {
    sections: ["项目经历", "项目经验"],
    fields: {
      name: ["项目名称"],
      role: ["项目角色", "项目职务", "职务", "担任职务", "角色", "职位", "职责"],
      description: ["项目描述", "项目简介"],
      start_date: ["开始时间"],
      end_date: ["结束时间"],
    },
  },
};
export function descriptor(kind: string): Kind | undefined {
  return Object.hasOwn(schema, kind) ? schema[kind] : undefined;
}
export function labelsFor(kind: string, key: string) {
  const fields = descriptor(kind)?.fields;
  return fields && Object.hasOwn(fields, key) ? fields[key] : [];
}
export function fieldLabel(kind: string, key: string) {
  return labelsFor(kind, key)[0] ?? key;
}

export function kindFor(section: string) {
  const name = group(section);
  return (
    Object.keys(schema).find((k) => schema[k].sections.includes(name)) ??
    section
  );
}

export interface FieldDefinition {
  fieldKey?: string;
  valueType?: "date" | "text";
  ambiguous?: true;
}

const datePrefixes = new Map([
  ["employment", ["工作", "任职", "实习"]],
  ["education", ["学习", "教育", "就读"]],
  ["project", ["项目"]],
  ["campus", ["校园", "在校", "校内", "活动"]],
]);
const period =
  /^(工作|任职|实习|学习|教育|就读|项目|校园|在校|校内|活动)?(开始|起始|结束|截止|终止|起止|开始及结束)(时间|日期|年月|月份)$/;
const namesByKind = new Map(
  Object.entries(schema).map(([kind, definition]) => {
    const names = new Map<string, string[]>();
    for (const [key, aliases] of Object.entries(definition.fields)) {
      for (const name of new Set([key, ...aliases].map(norm))) {
        const matches = names.get(name) ?? [];
        matches.push(key);
        names.set(name, matches);
      }
    }
    return [kind, names] as const;
  }),
);

export function resolveField(kind: string, name: string): FieldDefinition {
  const spelling = norm(name);
  let keys = namesByKind.get(kind)?.get(spelling);
  if (!keys) {
    const prefix = datePrefixes.get(kind);
    const parts = prefix && period.exec(spelling);
    if (!parts || (parts[1] && !prefix!.includes(parts[1]))) return {};
    if (["起止", "开始及结束"].includes(parts[2])) return { ambiguous: true };
    keys = [["开始", "起始"].includes(parts[2]) ? "start_date" : "end_date"];
  }
  if (keys.length !== 1) return { ambiguous: true };
  const key = keys[0];
  return {
    fieldKey: key,
    valueType: key.endsWith("_date") ? "date" : "text",
  };
}

// Exact custom keys remain addressable when the section has no standard definition.
export function fieldKey(kind: string, name: string) {
  return resolveField(kind, name).fieldKey ?? name;
}
