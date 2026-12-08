import { ObjectId, Types } from "mongoose";
import { Message } from "./message.interface";
import type { GenerationStatus } from "@/models/chat_session.model";

export interface ChatSession {
  _id?: string,
  user_id: string | ObjectId | {
    prompt: string
  },
  name: string,
  chatbot_id?: {
    prompt: string
  } | string | ObjectId,
  uuid?: string,
  can_message?: boolean,
  deleted_at?: Date | null,
  messages?: Message[],
  generation?: Generation,
  created_at?: Date,
  updated_at?: Date,
  updatedAt?: Date
};

export interface Generation {
  id: string,
  status: GenerationStatus,
  reply_id: Types.ObjectId,
  heartbeat_at: Date
}
