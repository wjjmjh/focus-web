import type {
  Attachment,
  FocusSession,
  Project,
  Tag,
  Task,
  TaskActivity,
} from "../shared/types";
import { db, type FocusDatabase } from "./database";

export interface TaskRepository {
  get(id: string): Promise<Task | undefined>;
  create(task: Task): Promise<void>;
  update(id: string, patch: Partial<Task>): Promise<void>;
  delete(id: string): Promise<void>;
  listByProject(projectId: string): Promise<Task[]>;
}

export interface ProjectRepository {
  get(id: string): Promise<Project | undefined>;
  create(project: Project): Promise<void>;
  update(id: string, patch: Partial<Project>): Promise<void>;
  delete(id: string): Promise<void>;
  listAll(): Promise<Project[]>;
}

export interface FocusSessionRepository {
  create(session: FocusSession): Promise<void>;
  update(id: string, patch: Partial<FocusSession>): Promise<void>;
  delete(id: string): Promise<void>;
  listByTask(taskId: string): Promise<FocusSession[]>;
  findOpen(): Promise<FocusSession[]>;
}

export class DexieTaskRepository implements TaskRepository {
  private readonly database: FocusDatabase;
  constructor(database: FocusDatabase = db) {
    this.database = database;
  }
  get(id: string) {
    return this.database.tasks.get(id);
  }
  async create(task: Task) {
    await this.database.tasks.add(task);
  }
  async update(id: string, patch: Partial<Task>) {
    await this.database.tasks.update(id, patch);
  }
  async delete(id: string) {
    await this.database.tasks.delete(id);
  }
  listByProject(projectId: string) {
    return this.database.tasks.where("projectId").equals(projectId).toArray();
  }
}

export class DexieProjectRepository implements ProjectRepository {
  private readonly database: FocusDatabase;
  constructor(database: FocusDatabase = db) {
    this.database = database;
  }
  get(id: string) {
    return this.database.projects.get(id);
  }
  async create(project: Project) {
    await this.database.projects.add(project);
  }
  async update(id: string, patch: Partial<Project>) {
    await this.database.projects.update(id, patch);
  }
  async delete(id: string) {
    await this.database.projects.delete(id);
  }
  listAll() {
    return this.database.projects.toArray();
  }
}

export class DexieFocusSessionRepository implements FocusSessionRepository {
  private readonly database: FocusDatabase;
  constructor(database: FocusDatabase = db) {
    this.database = database;
  }
  async create(session: FocusSession) {
    await this.database.focusSessions.add(session);
  }
  async update(id: string, patch: Partial<FocusSession>) {
    await this.database.focusSessions.update(id, patch);
  }
  async delete(id: string) {
    await this.database.focusSessions.delete(id);
  }
  listByTask(taskId: string) {
    return this.database.focusSessions.where("taskId").equals(taskId).toArray();
  }
  findOpen() {
    return this.database.focusSessions.filter((s) => s.endedAt === undefined).toArray();
  }
}

export type { Tag, TaskActivity, Attachment };
