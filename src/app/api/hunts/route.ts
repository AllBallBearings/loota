import { parseStartConfig } from '@/lib/huntStart';
import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isAdminRequest } from '@/lib/adminAuth';
import { signPlayerToken } from '@/lib/prize-crypto';
import { findCardBrand } from '@/lib/cardBrands';
import { HttpError, parsePrizeConfig } from '@/lib/prizes/rules';

/**
 * @swagger
 * /api/hunts:
 *   post:
 *     summary: Create a new hunt
 *     description: Creates a new hunt with specified type, creator, and associated pins.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - type
 *               - creatorId
 *               - pins
 *             properties:
 *               name:
 *                 type: string
 *                 description: Optional name for the hunt.
 *               type:
 *                 type: string
 *                 description: The type of the hunt (e.g., 'geolocation' or 'proximity').
 *                 enum: [geolocation, proximity]
 *               creatorId:
 *                 type: string
 *                 format: uuid
 *                 description: The ID of the user creating the hunt.
 *               creatorName:
 *                 type: string
 *                 description: The name of the user creating the hunt.
 *               pins:
 *                 type: array
 *                 description: An array of pin objects associated with the hunt.
 *                 items:
 *                   type: object
 *                   properties:
 *                     lat:
 *                       type: number
 *                       format: float
 *                       description: Latitude for geolocation pins.
 *                     lng:
 *                       type: number
 *                       format: float
 *                       description: Longitude for geolocation pins.
 *                     distanceFt:
 *                       type: number
 *                       format: float
 *                       description: Distance in feet for proximity pins.
 *                     directionStr:
 *                       type: string
 *                       description: Direction string for proximity pins (e.g., "N45E").
 *                     x:
 *                       type: number
 *                       format: float
 *                       description: Relative X coordinate for proximity pins.
 *                     y:
 *                       type: number
 *                       format: float
 *                       description: Relative Y coordinate for proximity pins.
 *                     objectType:
 *                       type: string
 *                       description: Type of loot object (coin, giftCard, etc.)
 *                       default: coin
 *               proximityRadiusFt:
 *                 type: number
 *                 format: float
 *                 description: Placement radius in feet for proximity hunts.
 *     responses:
 *       201:
 *         description: Hunt created successfully. Returns the new hunt's ID.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 huntId:
 *                   type: string
 *                   format: uuid
 *                   example: "a1b2c3d4-e5f6-7890-1234-567890abcdef"
 *       400:
 *         description: Invalid request data.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Invalid request data
 *       500:
 *         description: Internal Server Error.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Internal Server Error
 */
/**
 * @swagger
 * /api/hunts:
 *   get:
 *     summary: Retrieve all hunts
 *     description: Returns a list of all available hunts.
 *     responses:
 *       200:
 *         description: A list of hunts.
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   id:
 *                     type: string
 *                     format: uuid
 *                   type:
 *                     type: string
 *                   createdAt:
 *                     type: string
 *                     format: date-time
 *                   updatedAt:
 *                     type: string
 *                     format: date-time
 *       500:
 *         description: Internal Server Error.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Internal Server Error
 */
export async function GET() {
  try {
    const hunts = await prisma.hunt.findMany();
    return NextResponse.json(hunts, { status: 200 });
  } catch (error) {
    console.error('Error fetching hunts:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}

/**
 * @swagger
 * /api/hunts:
 *   post:
 *     summary: Create a new hunt
 *     description: Creates a new hunt with specified type, creator, and associated pins.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - type
 *               - creatorId
 *               - pins
 *             properties:
 *               name:
 *                 type: string
 *                 description: Optional name for the hunt.
 *               type:
 *                 type: string
 *                 description: The type of the hunt (e.g., 'geolocation' or 'proximity').
 *                 enum: [geolocation, proximity]
 *               creatorId:
 *                 type: string
 *                 format: uuid
 *                 description: The ID of the user creating the hunt.
 *               creatorName:
 *                 type: string
 *                 description: The name of the user creating the hunt.
 *               pins:
 *                 type: array
 *                 description: An array of pin objects associated with the hunt.
 *                 items:
 *                   type: object
 *                   properties:
 *                     lat:
 *                       type: number
 *                       format: float
 *                       description: Latitude for geolocation pins.
 *                     lng:
 *                       type: number
 *                       format: float
 *                       description: Longitude for geolocation pins.
 *                     distanceFt:
 *                       type: number
 *                       format: float
 *                       description: Distance in feet for proximity pins.
 *                     directionStr:
 *                       type: string
 *                       description: Direction string for proximity pins (e.g., "N45E").
 *                     x:
 *                       type: number
 *                       format: float
 *                       description: Relative X coordinate for proximity pins.
 *                     y:
 *                       type: number
 *                       format: float
 *                       description: Relative Y coordinate for proximity pins.
 *                     objectType:
 *                       type: string
 *                       description: Type of loot object (coin, giftCard, etc.)
 *                       default: coin
 *               proximityRadiusFt:
 *                 type: number
 *                 format: float
 *                 description: Placement radius in feet for proximity hunts.
 *     responses:
 *       201:
 *         description: Hunt created successfully. Returns the new hunt's ID.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 huntId:
 *                   type: string
 *                   format: uuid
 *                   example: "a1b2c3d4-e5f6-7890-1234-567890abcdef"
 *       400:
 *         description: Invalid request data.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Invalid request data
 *       500:
 *         description: Internal Server Error.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Internal Server Error
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { name, type, creatorId, creatorName, creatorPhone, creatorEmail, preferredContactMethod, pins, proximityRadiusFt } = body;

    if (!type || !creatorId || !pins || !Array.isArray(pins) || !creatorPhone || !creatorEmail) {
      return NextResponse.json({ message: 'Invalid request data. Phone and email are required.' }, { status: 400 });
    }

    const config = parsePrizeConfig(body, pins, isAdminRequest(request));
    const start = parseStartConfig(body);
    const hostNote = typeof body.hostNote === 'string' ? body.hostNote.trim().slice(0, 1000) || null : null;

    // Ensure the creator user exists. If not, create a user with the provided name.
    // In a real application, creatorId would come from an authenticated session.
    let creatorUser = await prisma.user.findUnique({
      where: { id: creatorId },
    });

    const finalCreatorName = creatorName || "Anonymous Creator";

    // Phone and email are unique per user. A host who has also played already owns
    // theirs on the player record, so only copy free values; the hunt keeps its own.
    const takenByOther = async (where: { phone: string } | { email: string }) =>
      Boolean(await prisma.user.findFirst({ where: { ...where, id: { not: creatorId } }, select: { id: true } }));
    const userPhone = (await takenByOther({ phone: creatorPhone })) ? undefined : creatorPhone;
    const userEmail = (await takenByOther({ email: creatorEmail })) ? undefined : creatorEmail;

    if (!creatorUser) {
      console.log(`Creator user with ID ${creatorId} not found. Creating user: ${finalCreatorName}`);
      creatorUser = await prisma.user.create({
        data: {
          id: creatorId,
          name: finalCreatorName,
          phone: userPhone,
          email: userEmail,
        },
      });
    } else {
      // Update existing user's name and contact info if provided
      const updateData: { name?: string; phone?: string; email?: string } = {};
      if (creatorName && creatorUser.name !== finalCreatorName) {
        updateData.name = finalCreatorName;
      }
      if (userPhone && creatorUser.phone !== userPhone) {
        updateData.phone = userPhone;
      }
      if (userEmail && creatorUser.email !== userEmail) {
        updateData.email = userEmail;
      }
      
      if (Object.keys(updateData).length > 0) {
        creatorUser = await prisma.user.update({
          where: { id: creatorId },
          data: updateData,
        });
      }
    }

    const parsedProximityRadiusFt = proximityRadiusFt !== undefined && proximityRadiusFt !== null
      ? Number(proximityRadiusFt)
      : null;
    const proximityRadiusValue = Number.isFinite(parsedProximityRadiusFt)
      ? parsedProximityRadiusFt
      : null;

    const newHunt = await prisma.$transaction(async (tx) => {
      const hunt = await tx.hunt.create({
      data: {
        mode: config.mode,
        prizeTier: config.prizeTier,
        maxParticipants: config.maxParticipants,
        ...start,
        hostNote,
        hideCardBrands: body.hideCardBrands === true,
        collectionLimits: { create: config.limits },
        name: name || null,
        type: type,
        proximityRadiusFt: type === 'proximity' ? proximityRadiusValue : null,
        creatorPhone: creatorPhone,
        creatorEmail: creatorEmail,
        preferredContactMethod: preferredContactMethod || 'phone',
        creator: {
          connect: {
            id: creatorUser.id, // Connect using the ID of the found or created creator user
          },
        },
        pins: {
          create: pins.map((pin: { lat?: string; lng?: string; distanceFt?: string; directionStr?: string; x?: string; y?: string; objectType?: string; cardBrand?: string }, index: number) => ({
            lat: pin.lat !== undefined ? parseFloat(pin.lat) : null,
            lng: pin.lng !== undefined ? parseFloat(pin.lng) : null,
            distanceFt: pin.distanceFt !== undefined ? parseFloat(pin.distanceFt) : null,
            directionStr: pin.directionStr || null,
            x: pin.x !== undefined ? parseFloat(pin.x) : null,
            y: pin.y !== undefined ? parseFloat(pin.y) : null,
            objectType: pin.objectType || 'coin',
            cardBrand: pin.objectType === 'giftCard' ? findCardBrand(pin.cardBrand)?.id ?? null : null,
            order: index,
            maxCollections: config.pinMax[index],
          })),
        },
      },
      include: { pins: { select: { id: true, order: true } } },
      });

      if (config.prizes.length) {
        const pinIds = new Map(hunt.pins.map((pin) => [pin.order, pin.id]));
        await tx.prize.createMany({
          data: config.prizes.map(({ pinIndex, ...prize }) => ({
            ...prize,
            huntId: hunt.id,
            pinId: pinIndex === null ? null : pinIds.get(pinIndex),
          })),
        });
      }
      return hunt;
    });

    return NextResponse.json(
      { huntId: newHunt.id, hostToken: signPlayerToken('host', newHunt.id, creatorUser.id) },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof HttpError) {
      return NextResponse.json(error.body, { status: error.status });
    }
    console.error('Error creating hunt:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}
