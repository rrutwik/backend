import { MessageRole, MessageType } from "@/models/chat_session.model"

export interface Message {
    _id?: string,
    role: MessageRole,
    text: string,
    type: MessageType,
    createdAt?: Date
    updatedAt?: Date
}
